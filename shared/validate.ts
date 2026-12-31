import { findCycle, OP_LABEL, retryProblem } from './engine.ts'
import { hasValue } from './environments.ts'
import { importFlow } from './flowfile.ts'
import { circleProblem, includedFlow } from './flows.ts'
import { badLine } from './json.ts'
import { BUILT_IN, savedNames, splitName, usedNames } from './template.ts'
import type { FlowDoc, FlowNode, NodeData, Variable } from './types.ts'
import { errorMessage } from './util.ts'

/** Errors stop a run or break the editor. Warnings are worth a look but may be intended. */
export type Problems = {
  errors: string[]
  warnings: string[]
  /** The file has the wrong shape, so the app cannot open it at all. */
  broken?: true
}

type Obj = Record<string, unknown>
const PORTS: Record<NodeData['kind'], string[]> = { start: ['out'], request: ['success', 'fail'], condition: ['true', 'false'], loop: ['each', 'done'], delay: ['done'], flow: ['success', 'fail'] }
const OPS = Object.keys(OP_LABEL)
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Checks a flow file without sending anything. `globals` are the global variables of the app it goes into, and `here` its flows, which the file can run without including them. */
export function validateFlow(text: string, globals: Variable[] = [], here: { id: string }[] = []): Problems {
  let doc: FlowDoc
  try {
    doc = importFlow(text).doc
  } catch (e) {
    return { errors: [errorMessage(e)], warnings: [], broken: true }
  }
  // The other checks read these fields, so they need the right shape first.
  const flows = Object.entries(doc.flows ?? {})
  const shape = [...checkShape(doc), ...flows.flatMap(([id, f]) => checkShape(f.doc).map((e) => `flows.${id}.doc: ${e}`))]
  if (shape.length) return { errors: shape, warnings: [], broken: true }
  const shared = new Set(globals.filter(hasValue).map((g) => g.key))
  const known = new Set(here.map((f) => f.id))
  const { errors, warnings } = checkMeaning(doc, doc, shared, known)
  const circle = circleProblem(doc)
  if (circle) errors.push(circle)
  for (const [id, f] of flows) {
    const inner = checkMeaning(f.doc, doc, shared, known, new Set(inputsFor(doc, id)))
    const named = (x: string) => `In the flow "${f.name}": ${x}`
    errors.push(...inner.errors.map(named))
    warnings.push(...inner.warnings.map(named))
  }
  return { errors, warnings }
}

/** Names of the variables that blocks set for a flow they run. */
const inputsFor = (doc: FlowDoc, id: string) => [doc, ...Object.values(doc.flows ?? {}).map((f) => f.doc)]
  .flatMap((d) => d.nodes.flatMap((n) => (n.data.kind === 'flow' && n.data.flowId === id ? n.data.inputs.map((i) => i.variable) : [])))

function checkShape(doc: FlowDoc): string[] {
  const errors: string[] = []
  const field = (o: Obj, key: string, type: 'string' | 'number' | 'boolean', at: string) => {
    if (typeof o[key] !== type) errors.push(`${at}.${key} must be a ${type}.`)
  }
  const oneOf = (o: Obj, key: string, allowed: string[], at: string) => {
    if (!allowed.includes(o[key] as string)) errors.push(`${at}.${key} must be one of: ${allowed.join(', ')}.`)
  }
  const child = (o: Obj, key: string, at: string, check: (v: Obj, at: string) => void) => {
    const v = o[key]
    if (isObj(v)) check(v, `${at}.${key}`)
    else errors.push(`${at}.${key} must be an object.`)
  }
  /** Every item needs its own id, because the editor finds items by it. */
  const list = (v: unknown, at: string, check: (item: Obj, at: string) => void) => {
    if (!Array.isArray(v)) return void errors.push(`${at} must be a list.`)
    const ids = new Set<unknown>()
    v.forEach((item, i) => {
      const here = `${at}[${i}]`
      if (!isObj(item)) return void errors.push(`${here} must be an object.`)
      if (typeof item.id !== 'string' || !item.id) errors.push(`${here}.id must be a text that is not empty.`)
      else if (ids.has(item.id)) errors.push(`${here}.id "${item.id}" is used twice.`)
      ids.add(item.id)
      check(item, here)
    })
  }
  const strings = (...keys: string[]) => (o: Obj, at: string) => keys.forEach((k) => field(o, k, 'string', at))
  const row = (o: Obj, at: string) => { strings('key', 'value')(o, at); field(o, 'enabled', 'boolean', at) }

  list(doc.nodes, 'nodes', (n, at) => {
    child(n, 'position', at, (p, here) => { field(p, 'x', 'number', here); field(p, 'y', 'number', here) })
    oneOf(n, 'type', Object.keys(PORTS), at)
    child(n, 'data', at, (d, here) => {
      if (d.kind !== n.type) return void errors.push(`${here}.kind must be the same as ${at}.type.`)
      if (d.kind !== 'start') field(d, 'name', 'string', here)
      if (d.kind === 'request') {
        child(d, 'request', here, (r, req) => {
          strings('method', 'url')(r, req)
          list(r.query, `${req}.query`, row)
          list(r.headers, `${req}.headers`, row)
          child(r, 'body', req, (b, body) => {
            oneOf(b, 'mode', ['none', 'json', 'text', 'urlencoded', 'form'], body)
            field(b, 'text', 'string', body)
            list(b.fields, `${body}.fields`, row)
          })
        })
        list(d.checks, `${here}.checks`, (c, check) => {
          oneOf(c, 'source', ['status', 'time', 'body', 'header'], check)
          oneOf(c, 'op', OPS, check)
          strings('path', 'value')(c, check)
        })
        list(d.saves, `${here}.saves`, (s, save) => {
          oneOf(s, 'source', ['body', 'header', 'status', 'cookie'], save)
          strings('variable', 'path')(s, save)
        })
        field(d, 'timeoutMs', 'number', here)
        if (d.retry !== undefined) child(d, 'retry', here, (r, retry) => { field(r, 'tries', 'number', retry); field(r, 'waitMs', 'number', retry) })
        if (d.skipSpec !== undefined) field(d, 'skipSpec', 'boolean', here)
        if (d.skipCookies !== undefined) field(d, 'skipCookies', 'boolean', here)
        if (d.responses !== undefined) child(d, 'responses', here, (r, responses) => { for (const status of Object.keys(r)) child(r, status, responses, () => {}) })
        if (d.folder !== undefined) field(d, 'folder', 'string', here)
      } else if (d.kind === 'condition') {
        strings('left', 'right')(d, here)
        oneOf(d, 'op', OPS, here)
      } else if (d.kind === 'loop') {
        strings('source', 'item')(d, here)
        oneOf(d, 'mode', ['count', 'list'], here)
      } else if (d.kind === 'flow') {
        field(d, 'flowId', 'string', here)
        list(d.inputs, `${here}.inputs`, strings('variable', 'value'))
        list(d.saves, `${here}.saves`, strings('variable', 'from'))
      } else if (d.kind === 'delay') field(d, 'ms', 'string', here)
    })
  })
  if (doc.schemas !== undefined) child(doc, 'schemas', 'doc', () => {})
  list(doc.edges, 'edges', strings('source', 'target'))
  list(doc.variables, 'variables', (v, at) => { strings('key', 'value')(v, at); field(v, 'secret', 'boolean', at)
    if (v.values !== undefined) child(v, 'values', at, (o, here) => { for (const name of Object.keys(o)) field(o, name, 'string', here) })
  })
  return errors
}

/** `file` is the doc that holds the other flows, `known` the ids of those outside the file, and `given` what the blocks that run this flow set. */
function checkMeaning(doc: FlowDoc, file: FlowDoc, globals: Set<string>, known: Set<string>, given = new Set<string>()): Problems {
  const errors: string[] = []
  const warnings: string[] = []
  const nodes = new Map(doc.nodes.map((n) => [n.id, n]))
  const label = (n: FlowNode) => (n.data.kind === 'start' ? 'Start' : `"${n.data.name || n.id}"`)

  const starts = doc.nodes.filter((n) => n.type === 'start')
  if (starts.length !== 1) errors.push(`The flow needs exactly one start block, but has ${starts.length}.`)
  for (const e of doc.edges) {
    const from = nodes.get(e.source)
    const to = nodes.get(e.target)
    if (!from) errors.push(`Edge "${e.id}" starts at "${e.source}", which does not exist.`)
    else if (!PORTS[from.type].includes(e.sourceHandle ?? 'out')) errors.push(`Edge "${e.id}": sourceHandle of a ${from.type} block must be ${PORTS[from.type].join(' or ')}, not "${e.sourceHandle ?? ''}".`)
    if (!to) errors.push(`Edge "${e.id}" ends at "${e.target}", which does not exist.`)
    else if (to.type === 'start') errors.push(`Edge "${e.id}" ends at Start, which has no input.`)
    if ((e.targetHandle ?? 'in') !== 'in') errors.push(`Edge "${e.id}": targetHandle must be "in".`)
  }
  const cycle = findCycle(doc)
  if (cycle) errors.push(`${label(cycle)} is part of a circular connection. Use a Loop block to repeat requests.`)

  /** Blocks in the order a run reaches them, as in the engine: port by port, then from top to bottom. */
  const reach = (from: FlowNode, ports = PORTS[from.type], seen = new Set<string>()): Set<string> => {
    for (const port of ports) {
      const next = doc.edges.filter((e) => e.source === from.id && (e.sourceHandle ?? 'out') === port).map((e) => nodes.get(e.target)).filter((n) => n !== undefined)
      for (const n of next.sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x)) {
        if (seen.has(n.id)) continue
        seen.add(n.id)
        reach(n, undefined, seen)
      }
    }
    return seen
  }
  const order = starts.length ? [...reach(starts[0])] : []
  if (starts.length && !order.length) errors.push('Nothing is connected to Start.')
  for (const n of doc.nodes) if (n.type !== 'start' && !order.includes(n.id)) warnings.push(`${label(n)} is not connected to Start, so it never runs.`)

  const declared = new Map<string, string>()
  for (const v of doc.variables) {
    if (declared.has(v.key)) errors.push(`Variable "${v.key}" is declared twice.`)
    declared.set(v.key, v.value || Object.values(v.values ?? {}).find(Boolean) || '')
    if (v.secret && hasValue(v)) warnings.push(`Secret variable "${v.key}" has a value in the file. Leave it empty before sharing the file.`)
  }
  const savedAt = new Map<string, number>()
  order.forEach((id, i) => {
    const data = nodes.get(id)!.data
    for (const name of savedNames(data)) if (!savedAt.has(name)) savedAt.set(name, i)
  })
  const loops = doc.nodes.flatMap((n) => (n.data.kind === 'loop' ? [{ names: [n.data.item || 'item', 'index'], inside: reach(n, ['each']) }] : []))

  const needValue = new Set<string>()
  const fromGlobals = new Set<string>()
  const checkName = (name: string, user: string, at: number, id?: string) => {
    if (name.startsWith('$')) {
      if (!BUILT_IN.includes(name)) errors.push(`${user} uses {{${name}}}, which is not built in. Use one of: ${BUILT_IN.join(', ')}.`)
      return
    }
    const options = [name, splitName(name)[0]]
    if (options.some((o) => declared.get(o) || given.has(o) || (savedAt.get(o) ?? Infinity) < at)) return
    if (id && loops.some((l) => l.inside.has(id) && options.some((o) => l.names.includes(o)))) return
    const shared = options.find((o) => globals.has(o))
    if (shared) return void fromGlobals.add(shared)
    if (options.some((o) => savedAt.has(o))) errors.push(`${user} uses {{${name}}} before a block saves it.`)
    else if (options.some((o) => declared.has(o))) needValue.add(options.find((o) => declared.has(o))!)
    else if (loops.some((l) => options.some((o) => l.names.includes(o)))) errors.push(`${user} uses {{${name}}}, which only exists inside the loop, on its "each" port.`)
    else errors.push(`${user} uses {{${name}}}, which is not in variables and is not saved by any block.`)
  }

  for (const n of doc.nodes) {
    const { data } = n
    // A block that never runs may use anything that is saved.
    const at = order.includes(n.id) ? order.indexOf(n.id) : Infinity
    for (const name of new Set(usedNames(data.kind === 'condition' && (data.op === 'exists' || data.op === 'missing') ? { ...data, left: '' } : data))) checkName(name, label(n), at, n.id)
    if (data.kind === 'delay' && !data.ms.includes('{{') && !(Number(data.ms) >= 0 && Number(data.ms) <= 3_600_000)) errors.push(`${label(n)}: the delay must be a number of milliseconds, up to one hour.`)
    if (data.kind === 'flow') {
      const inner = includedFlow(file, data.flowId)
      if (!data.flowId) errors.push(`${label(n)}: choose the flow it runs, in "flowId".`)
      else if (!inner && !known.has(data.flowId)) errors.push(`${label(n)} runs the flow "${data.flowId}", which is not in "flows".`)
      if (!inner) continue
      const has = new Set([...inner.doc.variables.map((v) => v.key), ...data.inputs.map((i) => i.variable), ...globals, ...inner.doc.nodes.flatMap((x) => savedNames(x.data))])
      for (const s of data.saves) if (!has.has(s.from) && !has.has(splitName(s.from)[0])) errors.push(`${label(n)} keeps "${s.from}", which the flow "${inner.name}" does not save.`)
    }
    if (data.kind !== 'request') continue
    const { url, body } = data.request
    const first = /^\s*\{\{\s*([^{}]+?)\s*\}\}/.exec(url)?.[1]
    const start = (first && declared.get(first)) || url.trim()
    if (!/^(https?:\/\/|\{\{)/i.test(start)) errors.push(`${label(n)}: the URL must start with http:// or https://${first ? `, but the value of {{${first}}} does not` : ', or with a variable such as {{baseUrl}}'}.`)
    if (!(data.timeoutMs > 0)) errors.push(`${label(n)}: timeoutMs must be more than 0.`)
    const retry = data.retry && retryProblem(data.retry)
    if (retry) errors.push(`${label(n)}: ${retry}`)
    if (data.saves.some((s) => s.source === 'cookie' && !s.path.trim())) errors.push(`${label(n)}: a value saved from a cookie needs its name in "path".`)
    const line = body.mode === 'json' ? badLine(body.text) : 0
    if (line) warnings.push(`${label(n)}: the JSON body has a mistake on line ${line}.`)
    for (const c of data.checks) {
      if (c.value.includes('{{')) continue
      if (c.op === 'matches') try { new RegExp(c.value) } catch { errors.push(`${label(n)}: "${c.value}" is not a valid regular expression.`) }
      if ((c.op === 'lt' || c.op === 'gt') && (!c.value.trim() || Number.isNaN(Number(c.value)))) errors.push(`${label(n)}: a "${c.op}" check needs a number, not "${c.value}".`)
    }
  }
  for (const v of doc.variables) for (const name of new Set([v.value, ...Object.values(v.values ?? {})].flatMap((ms) => usedNames({ kind: 'delay', name: '', ms })))) checkName(name, `Variable "${v.key}"`, Infinity)
  if (needValue.size) warnings.push(`Set a value before running: ${[...needValue].join(', ')}.`)
  if (fromGlobals.size) warnings.push(`Uses global variables of this computer: ${[...fromGlobals].join(', ')}. Anyone else who opens the file must set them.`)
  return { errors, warnings }
}
