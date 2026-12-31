import { checkContract } from './contract.ts'
import { CookieJar, type Cookie } from './cookies.ts'
import { circleProblem, includedFlow } from './flows.ts'
import { SENSITIVE } from './redact.ts'
import type { Check, CheckResult, FlowData, FlowDoc, FlowNode, Op, PreparedRequest, RequestData, ResponseData, RunEvent, RunResult, Sender, Step } from './types.ts'
import { evaluate, render, renderJson, splitName, type Vars } from './template.ts'
import { display, errorMessage, getPath, uid } from './util.ts'

const MAX_LOOP = 1000
export const MAX_TRIES = 100
export const MAX_WAIT = 3_600_000
export const retryProblem = ({ tries, waitMs }: NonNullable<RequestData['retry']>): string | undefined =>
  !(Number.isInteger(tries) && tries >= 1 && tries <= MAX_TRIES) ? `The number of tries must be a whole number from 1 to ${MAX_TRIES}.`
  : !(waitMs >= 0 && waitMs <= MAX_WAIT) ? 'The wait between tries must be a number of milliseconds, up to one hour.'
  : undefined

export type RunOptions = {
  doc: FlowDoc
  send: Sender
  emit?: (e: RunEvent) => void
  signal?: AbortSignal
  /** Overrides the flow's starting variables. */
  vars?: Vars
  /** Cookies to start with. */
  cookies?: Cookie[]
  /** Name of the environment the variables are for, to show with the result. */
  environment?: string
  /** Run just this block. */
  only?: string
}

export function compare(op: Op, actual: unknown, expected: string): boolean {
  if (op === 'exists') return actual !== undefined && actual !== null
  if (op === 'missing') return actual === undefined || actual === null
  if (op === 'neq') return !compare('eq', actual, expected)
  if (actual === undefined) return false
  if (op === 'eq') return display(actual) === expected
  if (op === 'contains') {
    return Array.isArray(actual) ? actual.some((v) => display(v) === expected) : display(actual).includes(expected)
  }
  if (op === 'matches') return new RegExp(expected).test(display(actual))
  const a = Number(actual)
  const b = Number(expected)
  if (expected.trim() === '' || Number.isNaN(a) || Number.isNaN(b)) return false
  return op === 'lt' ? a < b : a > b
}

export const OP_LABEL: Record<Op, string> = {
  eq: 'equals', neq: 'does not equal', contains: 'contains', exists: 'exists', missing: 'is missing',
  lt: 'is less than', gt: 'is greater than', matches: 'matches',
}

export function prepare(data: RequestData, vars: Vars): PreparedRequest {
  const r = data.request
  const on = <T extends { enabled: boolean; key: string }>(list: T[]) => list.filter((f) => f.enabled && f.key)
  const raw = render(r.url, vars).trim()
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error(`"${raw}" is not a full URL. It should start with http:// or https://.`)
  }
  if (!/^https?:$/.test(url.protocol)) throw new Error(`Only http and https URLs can be sent, not ${url.protocol}`)
  for (const q of on(r.query)) url.searchParams.append(render(q.key, vars), render(q.value, vars))
  const headers = on(r.headers).map((h): [string, string] => [render(h.key, vars), render(h.value, vars)])
  const defaultType = (t: string) => {
    if (!headers.some(([k]) => k.toLowerCase() === 'content-type')) headers.push(['Content-Type', t])
  }
  let body: PreparedRequest['body']
  if (r.body.mode === 'json') {
    body = { type: 'text', text: renderJson(r.body.text, vars) }
    defaultType('application/json')
  } else if (r.body.mode === 'text') {
    body = { type: 'text', text: r.body.text.replace(/\{\{[^{}]+\}\}/g, (m) => render(m, vars)) }
    defaultType('text/plain')
  } else if (r.body.mode === 'urlencoded') {
    body = { type: 'text', text: new URLSearchParams(on(r.body.fields).map((f) => [render(f.key, vars), render(f.value, vars)])).toString() }
    defaultType('application/x-www-form-urlencoded')
  } else if (r.body.mode === 'form') {
    body = { type: 'form', fields: on(r.body.fields).map((f) => ({ key: render(f.key, vars), value: render(f.value, vars), file: f.file })) }
  }
  return { method: r.method, url: url.href, headers, body, timeoutMs: data.timeoutMs }
}

function parseBody(res: ResponseData): unknown {
  try {
    return JSON.parse(res.body)
  } catch {
    return undefined
  }
}

const header = (res: ResponseData, name: string) => res.headers.find(([k]) => k.toLowerCase() === name.trim().toLowerCase())?.[1]

function runCheck(c: Check, res: ResponseData, json: unknown, ms: number, vars: Vars): CheckResult {
  const expected = render(c.value, vars)
  const actual =
    c.source === 'status' ? res.status
    : c.source === 'time' ? ms
    : c.source === 'header' ? header(res, c.path)
    : c.path.trim() ? getPath(json, c.path) : (json ?? res.body)
  const subject = c.source === 'time' ? 'Response time (ms)' : c.source === 'status' ? 'Status' : c.source === 'header' ? `Header ${c.path}` : c.path || 'Body'
  const needsValue = c.op !== 'exists' && c.op !== 'missing'
  return { label: `${subject} ${OP_LABEL[c.op]}${needsValue ? ` ${expected}` : ''}`, ok: compare(c.op, actual, expected), actual: display(actual) }
}

export function findCycle(doc: FlowDoc): FlowNode | undefined {
  const state = new Map<string, 1 | 2>()
  const visit = (id: string): string | undefined => {
    if (state.get(id) === 1) return id
    if (state.get(id) === 2) return undefined
    state.set(id, 1)
    for (const e of doc.edges) if (e.source === id) {
      const hit = visit(e.target)
      if (hit) return hit
    }
    state.set(id, 2)
    return undefined
  }
  for (const n of doc.nodes) {
    const hit = visit(n.id)
    if (hit) return doc.nodes.find((x) => x.id === hit)
  }
  return undefined
}

const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const stop = () => { clearTimeout(t); reject(signal.reason) }
    const t = setTimeout(() => { signal.removeEventListener('abort', stop); resolve() }, ms)
    signal.addEventListener('abort', stop, { once: true })
  })

const startValues = (doc: FlowDoc): Vars => Object.fromEntries(doc.variables.filter((v) => v.key && v.value !== '').map((v) => [v.key, v.value]))

/** What a flow shares with the flows it runs. `flows` is the doc that holds them. */
type Shared = { flows: FlowDoc; send: Sender; emit: (e: RunEvent) => void; signal: AbortSignal; overrides: Vars; session: CookieJar; steps: Step[]; secrets: Set<string> }
/** Where a flow runs that a block started. `prefix` keeps the ids of its blocks apart from those on the canvas. */
type Place = { prefix: string; inside?: Step['inside']; iteration?: string }

/** Runs one flow and changes `globals`, its variables. Returns what stopped it from running, and the name of the first block that failed. */
async function runDoc(doc: FlowDoc, globals: Vars, shared: Shared, place: Place = { prefix: '' }, only?: string): Promise<{ error?: string; failedAt?: string }> {
  const { send, emit, signal, session, steps } = shared
  const nodes = new Map(doc.nodes.map((n) => [n.id, n]))
  let failedAt: string | undefined
  let count = 0

  type Scope = { locals: Vars; seen: Set<string>; iteration?: string }
  const varsFor = (s: Scope): Vars => ({ ...globals, ...s.locals })

  async function follow(id: string, port: string, scope: Scope): Promise<void> {
    if (only) return
    const next = doc.edges
      .filter((e) => e.source === id && (e.sourceHandle ?? 'out') === port)
      .map((e) => nodes.get(e.target))
      .filter((n) => n !== undefined)
      .sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x)
    if (doc.parallel) await Promise.all(next.map((n) => runNode(n, scope)))
    else for (const n of next) await runNode(n, scope)
  }

  async function runNode(node: FlowNode, scope: Scope): Promise<void> {
    if (signal.aborted || scope.seen.has(node.id)) return
    scope.seen.add(node.id)
    const data = node.data
    if (data.kind === 'start') return follow(node.id, 'out', scope)

    const step: Step = { id: uid(), nodeId: place.prefix + node.id, name: data.name, kind: data.kind, ...(place.inside && { inside: place.inside }), iteration: scope.iteration, status: 'running', durationMs: 0 }
    count++
    steps.push(step)
    emit({ type: 'step', step: { ...step } })
    const begun = performance.now()
    const finish = (status: 'success' | 'fail', port?: string) => {
      if (status === 'fail') failedAt ??= data.name
      step.status = status
      step.port = port
      step.durationMs = Math.round(performance.now() - begun)
      emit({ type: 'step', step: { ...step } })
    }

    let port: string
    let items: unknown[] | undefined
    try {
      const vars = varsFor(scope)
      if (data.kind === 'request') {
        await runRequest(data, step, vars)
        port = step.error || step.checks?.some((c) => !c.ok) ? 'fail' : 'success'
      } else if (data.kind === 'flow') {
        await runInner(node.id, data, step, vars)
        port = 'success'
      } else if (data.kind === 'delay') {
        const ms = Number(render(data.ms, vars))
        if (!(ms >= 0 && ms <= MAX_WAIT)) throw new Error('The delay must be a number of milliseconds, up to one hour.')
        step.detail = `Waited ${ms} ms`
        await wait(ms, signal)
        port = 'done'
      } else if (data.kind === 'condition') {
        // A missing value is a valid thing to test for, so it is not an error here.
        let left: unknown
        try { left = evaluate(data.left, vars) } catch (e) { if (data.op !== 'exists' && data.op !== 'missing') throw e }
        const right = render(data.right, vars)
        port = compare(data.op, left, right) ? 'true' : 'false'
        step.detail = `${display(left)} ${OP_LABEL[data.op]}${data.op === 'exists' || data.op === 'missing' ? '' : ` ${right}`}: ${port}`
      } else {
        items = loopItems(data.mode, evaluate(data.source, vars))
        step.detail = `${items.length} ${items.length === 1 ? 'iteration' : 'iterations'}`
        port = 'done'
      }
    } catch (e) {
      step.error = signal.aborted ? 'Stopped' : errorMessage(e)
      const hasFail = data.kind === 'request' || data.kind === 'flow'
      finish('fail', hasFail ? 'fail' : undefined)
      if (hasFail && !signal.aborted) await follow(node.id, 'fail', scope)
      return
    }
    finish(port === 'fail' ? 'fail' : 'success', port)
    if (items && data.kind === 'loop') {
      for (let i = 0; i < items.length && !signal.aborted; i++) {
        await follow(node.id, 'each', {
          locals: { ...scope.locals, [data.item || 'item']: items[i], index: i },
          seen: new Set([node.id]),
          iteration: `${scope.iteration ? `${scope.iteration} › ` : ''}${i + 1}/${items.length}`,
        })
      }
    }
    if (!signal.aborted) await follow(node.id, port, scope)
  }

  /** Runs another flow with its own variables. It shares the cookies, and only the values in `saves` come back. */
  async function runInner(id: string, data: FlowData, step: Step, vars: Vars) {
    if (!data.flowId) throw new Error('Open the block and choose the flow it runs.')
    const flow = includedFlow(shared.flows, data.flowId)
    if (!flow) throw new Error('The flow that this block runs no longer exists. Open the block and choose another one.')
    step.detail = `Ran the flow "${flow.name}"`
    const values: Vars = { ...startValues(flow.doc), ...shared.overrides }
    const isSecret = (name: string) => SENSITIVE.test(name) || flow.doc.variables.some((v) => v.key === name && v.secret)
    const hide = (name: string, value: unknown) => { if (typeof value === 'string' && isSecret(name)) shared.secrets.add(value) }
    for (const i of data.inputs) {
      if (!i.variable) continue
      const value = evaluate(i.value, vars)
      hide(i.variable, value)
      values[i.variable] = value
    }
    const inside = { nodeId: place.inside?.nodeId ?? id, path: [...(place.inside?.path ?? []), data.name] }
    const end = await runDoc(flow.doc, values, shared, { prefix: `${place.prefix}${id}/`, inside, iteration: step.iteration })
    signal.throwIfAborted()
    if (end.error) throw new Error(`The flow "${flow.name}" could not run: ${end.error}`)
    if (end.failedAt !== undefined) throw new Error(`The flow "${flow.name}" failed at "${end.failedAt}".`)
    const saved: Vars = {}
    for (const s of data.saves) {
      if (!s.variable) continue
      let value: unknown
      try { value = evaluate(`{{${s.from.trim() || 'nothing'}}}`, values) } catch { throw new Error(`Could not save "${s.variable}": the flow "${flow.name}" has no value for "${s.from}".`) }
      hide(splitName(s.from)[0], value)
      saved[s.variable] = value
    }
    Object.assign(globals, saved)
    step.saved = saved
  }

  async function runRequest(data: RequestData, step: Step, vars: Vars) {
    if (data.missing) throw new Error('This endpoint was removed from its API spec. Open the block to keep it as a standalone request, or delete it.')
    const problem = data.retry && retryProblem(data.retry)
    if (problem) throw new Error(problem)
    const { tries, waitMs } = data.retry ?? { tries: 1, waitMs: 0 }
    // Every try sends the same request, so a generated id in it stays the same.
    const req = prepare(data, vars)
    step.request = {
      method: req.method, url: req.url, headers: req.headers,
      body: req.body?.type === 'text' ? req.body.text : req.body?.fields.map((f) => `${f.key}: ${f.file ? `[file ${f.file.name}]` : f.value}`).join('\n'),
    }
    // A block outside the session still needs cookies of its own, for a redirect that sets one and expects it back.
    const jar = data.skipCookies ? new CookieJar() : session
    for (let n = 1; ; n++) {
      if (tries > 1) step.detail = `Try ${n} of ${tries}`
      if (n > 1) {
        step.response = step.checks = step.saved = step.cookies = step.error = undefined
        emit({ type: 'step', step: { ...step } })
      }
      await tryRequest(data, req, step, vars, jar)
      const failed = Boolean(step.error) || step.checks?.some((c) => !c.ok)
      if (!failed || n >= tries) {
        if (tries > 1) step.detail = failed ? `Failed after ${n} tries` : `Passed on try ${n} of ${tries}`
        return
      }
      emit({ type: 'step', step: { ...step } })
      await wait(waitMs, signal)
    }
  }

  async function tryRequest(data: RequestData, req: PreparedRequest, step: Step, vars: Vars, jar: CookieJar) {
    step.request!.headers = jar.apply(req.headers, req.url)
    const sent = performance.now()
    let res: ResponseData
    try {
      res = await send(req, signal, jar, (changes) => { if (!data.skipCookies) step.cookies = [...(step.cookies ?? []), ...changes] })
    } catch (e) {
      if (signal.aborted) throw e
      step.error = errorMessage(e)
      return
    }
    const ms = Math.round(performance.now() - sent)
    step.response = res
    const json = parseBody(res)
    step.checks = data.checks.map((c) => runCheck(c, res, json, ms, vars))
    // Without an explicit status check, any 4xx or 5xx response counts as a failure.
    if (!data.checks.some((c) => c.source === 'status')) {
      step.checks.unshift({ label: 'Status is below 400', ok: res.status < 400, actual: String(res.status) })
    }
    if (data.responses && !data.skipSpec && req.method !== 'HEAD') step.checks.push(...checkContract(data.responses, doc.schemas ?? {}, res, json))
    if (step.checks.some((c) => !c.ok)) return
    step.saved = {}
    for (const s of data.saves) {
      if (!s.variable) continue
      const value = s.source === 'status' ? res.status : s.source === 'cookie' ? jar.value(s.path.trim(), req.url) : s.source === 'header' ? header(res, s.path) : s.path.trim() ? getPath(json, s.path) : (json ?? res.body)
      if (value === undefined) {
        step.error = `Could not save "${s.variable}": ${s.source === 'cookie' ? 'there is no cookie' : `the response has no ${s.source === 'header' ? 'header' : 'field'}`} "${s.path}".`
        return
      }
      globals[s.variable] = value
      step.saved[s.variable] = value
    }
  }

  let error: string | undefined
  const root: Scope = { locals: {}, seen: new Set(), iteration: place.iteration }
  const cycle = findCycle(doc)
  if (only) {
    const n = nodes.get(only)
    if (n) await runNode(n, root)
    else error = 'That block no longer exists.'
  } else if (cycle) {
    error = `"${cycle.data.kind === 'start' ? 'Start' : cycle.data.name}" is part of a circular connection. Use a Loop block to repeat requests.`
  } else {
    const start = doc.nodes.find((n) => n.type === 'start')
    if (start) await runNode(start, root)
    if (!count && !signal.aborted) error = 'Nothing is connected to Start.'
  }
  return { error, failedAt }
}

export async function runFlow({ doc, send, emit = () => {}, signal = new AbortController().signal, vars: overrides = {}, cookies, environment, only }: RunOptions): Promise<RunResult> {
  const startedAt = new Date()
  const t0 = performance.now()
  const steps: Step[] = []
  const secrets = new Set<string>()
  const globals: Vars = { ...startValues(doc), ...overrides }
  const session = new CookieJar(cookies)
  // A single block is run with the values that this flow saved before. They are not meant for other flows.
  const shared: Shared = { flows: doc, send, emit, signal, overrides: only ? {} : overrides, session, steps, secrets }
  const single = only ? doc.nodes.find((n) => n.id === only) : undefined
  // Checked before anything is sent.
  const circle = only && single?.data.kind !== 'flow' ? undefined : circleProblem(doc)
  const { error } = circle ? { error: circle } : await runDoc(doc, globals, shared, undefined, only)

  const failed = error || steps.some((s) => s.status === 'fail')
  const result: RunResult = {
    status: signal.aborted ? 'stopped' : failed ? 'failed' : 'passed',
    ...(environment && { environment }), error, startedAt: startedAt.toISOString(), durationMs: Math.round(performance.now() - t0), steps, variables: globals, cookies: session.all(),
    ...(secrets.size && { secrets: [...secrets] }),
  }
  return result
}

function loopItems(mode: 'count' | 'list', value: unknown): unknown[] {
  let items: unknown
  if (mode === 'count') {
    const n = Number(value)
    if (value === '' || !Number.isInteger(n) || n < 0) throw new Error('The repeat count must be a whole number.')
    if (n > MAX_LOOP) throw new Error(`A loop can run at most ${MAX_LOOP} times.`)
    items = Array.from({ length: n }, (_, i) => i + 1)
  } else {
    items = value
    if (typeof value === 'string') {
      try { items = JSON.parse(value) } catch { items = value.split(',').map((s) => s.trim()).filter(Boolean) }
    }
  }
  if (!Array.isArray(items)) throw new Error('The loop needs a list, such as a saved array or "a, b, c".')
  if (items.length > MAX_LOOP) throw new Error(`A loop can run at most ${MAX_LOOP} times.`)
  return items
}
