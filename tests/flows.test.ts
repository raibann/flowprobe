import { describe, expect, it } from 'vitest'
import { openStore } from '../server/db.ts'
import { runFlow } from '../shared/engine.ts'
import { exportFlow, importFlow, splitFlows } from '../shared/flowfile.ts'
import { allVariables, circleProblem, flowLinks, withFlows } from '../shared/flows.ts'
import { report } from '../shared/report.ts'
import { redactRun, runRows } from '../shared/rows.ts'
import { prepareRun } from '../shared/sync.ts'
import type { Collection, Flow, FlowData, FlowNode, NodeData, PreparedRequest, RequestData, ResponseData, Sender, Variable } from '../shared/types.ts'
import { emptyRequest, requestNode, stepName } from '../shared/util.ts'
import { validateFlow } from '../shared/validate.ts'

const v = (key: string, value: string, secret = false, values?: Record<string, string>): Variable => ({ id: key, key, value, secret, ...(values && { values }) })
const req = (name: string, url = `http://t/${name}`, extra: Partial<RequestData> = {}) => requestNode(name, { ...emptyRequest(), url }, extra)
const save = (variable: string) => ({ id: variable, variable, source: 'body' as const, path: variable })
const call = (flowId: string, inputs: Record<string, string> = {}, saves: Record<string, string> = {}, name = `run ${flowId}`): FlowData => ({
  kind: 'flow', name, flowId,
  inputs: Object.entries(inputs).map(([variable, value]) => ({ id: variable, variable, value })), saves: Object.entries(saves).map(([variable, from]) => ({ id: variable, variable, from })),
})
/** Every flow uses the same block ids, as copies of a flow do. */
function flow(id: string, blocks: Record<string, NodeData>, edges: string[], variables: Variable[] = []): Flow {
  const nodes: FlowNode[] = [{ id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { kind: 'start' } }, ...Object.entries(blocks).map(([key, data], i): FlowNode => ({ id: key, type: data.kind, position: { x: 0, y: i }, data }))]
  return { id, name: id.toUpperCase(), doc: { nodes, edges: edges.map((e) => { const [source, sourceHandle, target] = e.split(' '); return { id: e, source, sourceHandle, target, targetHandle: 'in' } }), variables, parallel: false } }
}
const recorder = (answer: (r: PreparedRequest) => Partial<ResponseData> & { json?: unknown } = () => ({})) => {
  const sent: PreparedRequest[] = []
  const send: Sender = async (r, _signal, jar) => {
    sent.push(r)
    const { json = {}, headers = [], status = 200 } = answer(r)
    const lines = headers.filter(([k]) => k === 'set-cookie').map(([, x]) => x)
    if (lines.length) jar?.store(lines, r.url)
    return { status, statusText: '', headers, body: JSON.stringify(json), size: 1 }
  }
  return { sent, send, paths: () => sent.map((r) => new URL(r.url).pathname) }
}
const ready = (all: Flow[], setup: { globals?: Variable[]; environment?: string; collections?: Collection[] } = {}) => prepareRun(all[0].doc, { find: (id) => all.find((f) => f.id === id), ...setup })
const LOGIN = () => flow('login', { a: req('login', 'http://t/login/{{user}}/{{pw}}', { saves: [save('token')] }) }, ['start out a'], [v('user', 'ann'), v('pw', 'own-pass', true)])

describe('running another flow', () => {
  it('starts it with its own values and the ones that are given, and keeps only the chosen ones', async () => {
    const r = recorder((q) => ({ json: q.url.includes('/login/') ? { token: `t-${q.url.split('/')[4]}` } : {} }))
    const main = flow('main', { a: call('login', { user: '{{who}}' }, { admin: 'token' }), b: call('login', {}, { guest: 'token' }), c: req('use', 'http://t/{{admin}}/{{guest}}') }, ['start out a', 'a success b', 'b success c'], [v('who', 'bob'), v('user', 'outer')])
    const res = await runFlow({ doc: ready([main, LOGIN()]), send: r.send })
    expect(r.paths()).toEqual(['/login/bob/own-pass', '/login/ann/own-pass', '/t-bob/t-ann'])
    expect(res).toMatchObject({ status: 'passed', variables: { who: 'bob', user: 'outer', admin: 't-bob', guest: 't-ann' } })
    expect(res.variables).not.toHaveProperty('token')
  })
  it('uses global variables and the environment, and values for the whole run', async () => {
    const inner = flow('inner', { a: req('a', 'http://t/{{host}}/{{key}}/{{row}}') }, ['start out a'], [v('host', 'local', false, { s1: 'stage' })])
    const r = recorder()
    const doc = ready([flow('main', { a: call('inner') }, ['start out a']), inner], { globals: [v('key', 'k', false, { s1: 'k-stage' })], environment: 's1' })
    await runRows({ doc, send: r.send, rows: [{ row: 1 }, { row: 2 }] })
    expect(r.paths()).toEqual(['/stage/k-stage/1', '/stage/k-stage/2'])
  })
  it('shares cookies in both directions', async () => {
    const r = recorder((q) => ({ headers: q.url.endsWith('/one') ? [['set-cookie', 'sid=1; Path=/']] : q.url.endsWith('/two') ? [['set-cookie', 'more=2; Path=/']] : [] }))
    const main = flow('main', { a: req('one'), b: call('inner'), c: req('three') }, ['start out a', 'a success b', 'b success c'])
    const res = await runFlow({ doc: ready([main, flow('inner', { a: req('two') }, ['start out a'])]), send: r.send })
    const cookie = (name: string) => res.steps.find((s) => s.name === name)!.request!.headers.find(([k]) => k === 'Cookie')?.[1]
    expect([cookie('one'), cookie('two'), cookie('three')]).toEqual([undefined, 'sid=1', 'sid=1; more=2'])
  })
  it('follows Fail when it fails, saves nothing, and still fails the run', async () => {
    const r = recorder((q) => ({ status: q.url.endsWith('/bad') ? 500 : 200 }))
    // The inner flow handles its failure, but it failed all the same.
    const inner = flow('inner', { a: req('bad'), b: req('cleanup') }, ['start out a', 'a fail b'], [v('x', '1')])
    const main = flow('main', { a: call('inner', {}, { x: 'x' }), good: req('good'), bad: req('recover') }, ['start out a', 'a success good', 'a fail bad'])
    const res = await runFlow({ doc: ready([main, inner]), send: r.send })
    expect(r.paths()).toEqual(['/bad', '/cleanup', '/recover'])
    expect(res.status).toBe('failed')
    expect(res.steps[0]).toMatchObject({ status: 'fail', port: 'fail', error: 'The flow "INNER" failed at "bad".' })
    expect(res.variables).toEqual({})
  })
  it('says what is wrong with a block that cannot run', async () => {
    const empty = flow('empty', {}, [])
    const problem = async (data: FlowData) => (await runFlow({ doc: ready([flow('main', { a: data, b: req('after') }, ['start out a', 'a fail b']), empty, LOGIN()]), send: recorder().send })).steps.map((s) => s.error ?? s.name)
    expect(await problem(call(''))).toEqual([expect.stringContaining('choose the flow'), 'after'])
    expect(await problem(call('deleted'))).toEqual([expect.stringContaining('no longer exists'), 'after'])
    expect(await problem(call('constructor'))).toEqual([expect.stringContaining('no longer exists'), 'after'])
    expect(await problem(call('empty'))).toEqual([expect.stringContaining('Nothing is connected to Start'), 'after'])
    const [missing] = await problem(call('login', { user: '{{nope}}' }))
    expect(missing).toContain('"nope" has no value')
    const ok = recorder(() => ({ json: { token: 't' } }))
    const res = await runFlow({ doc: ready([flow('main', { a: call('login', {}, { x: 'nothere' }) }, ['start out a']), LOGIN()]), send: ok.send })
    expect(res.steps[0].error).toBe('Could not save "x": the flow "LOGIN" has no value for "nothere".')
  })
  it('refuses flows that run each other in a circle, before anything is sent', async () => {
    const r = recorder()
    const self = flow('a', { x: req('x'), y: call('a') }, ['start out x', 'x success y'])
    expect((await runFlow({ doc: ready([self]), send: r.send })).error).toContain('The flow "A" runs itself.')
    const [a, b, c] = [['a', 'b'], ['b', 'c'], ['c', 'a']].map(([id, next]) => flow(id, { x: req('x'), y: call(next) }, ['start out x', 'x success y']))
    const res = await runFlow({ doc: ready([a, b, c]), send: r.send })
    expect(res).toMatchObject({ status: 'failed', steps: [], error: expect.stringContaining('"B" → "C" → "A" → "B"') })
    expect(r.sent).toHaveLength(0)
    expect(() => exportFlow({ ...a, doc: ready([a, b, c]) })).toThrow('circle')
    // Two ways to the same flow are no circle.
    expect(circleProblem(ready([flow('top', { x: call('m'), y: call('n') }, []), flow('m', { x: call('login') }, []), flow('n', { x: call('login') }, []), LOGIN()]))).toBeUndefined()
  })
  it('keeps inner steps apart from blocks with the same id, and names where they are', async () => {
    const mid = flow('mid', { a: call('login', {}, { token: 'token' }) }, ['start out a'])
    const main = flow('main', { loop: { kind: 'loop', name: 'L', mode: 'count', source: '2', item: 'item' }, a: call('mid', {}, { token: 'token' }) }, ['start out loop', 'loop each a'])
    const res = await runFlow({ doc: ready([main, mid, LOGIN()]), send: recorder(() => ({ json: { token: 't' } })).send })
    expect(res.steps.slice(1, 4).map((s) => [s.nodeId, stepName(s), s.inside?.nodeId, s.iteration])).toEqual([
      ['a', 'run mid', undefined, '1/2'], ['a/a', 'run mid › run login', 'a', '1/2'], ['a/a/a', 'run mid › run login › login', 'a', '1/2'],
    ])
    expect(new Set(res.steps.map((s) => s.id)).size).toBe(7)
    const store = openStore(':memory:')
    store.create(main)
    store.saveRun(main, res, 'app')
    // The last responses belong to blocks on the canvas.
    expect(store.responses('main')).toEqual({})
    for (const format of ['junit', 'html'] as const) expect(report(format, 'F', res)).toContain('run mid › run login › login [1/2]')
  })
  it('stops together with the outer flow', async () => {
    const abort = new AbortController()
    setTimeout(() => abort.abort(), 20)
    const inner = flow('inner', { a: { kind: 'delay', name: 'D', ms: '60000' } }, ['start out a'])
    const res = await runFlow({ doc: ready([flow('main', { a: call('inner'), b: req('b') }, ['start out a', 'a fail b']), inner]), send: recorder().send, signal: abort.signal })
    expect([res.status, res.steps.map((s) => s.error)]).toEqual(['stopped', ['Stopped', 'Stopped']])
  })
  it('checks its responses against the spec of its own collection', async () => {
    const collection: Collection = { id: 'c', name: 'C', kind: 'openapi', sourceUrl: null, updatedAt: '', warnings: [], variables: [], schemas: { '#/T': { type: 'object', required: ['token'] } },
      ops: [{ opKey: 'k', name: 'login', folder: '', request: { ...emptyRequest(), url: 'http://t/login' }, responses: { 200: { schema: { $ref: '#/T' } } } }] }
    const inner = flow('inner', { a: req('login', undefined, { ref: { collectionId: 'c', opKey: 'k' } }) }, ['start out a'])
    const res = await runFlow({ doc: ready([flow('main', { a: call('inner') }, ['start out a']), inner], { collections: [collection] }), send: recorder().send })
    expect(res.steps[1].checks).toContainEqual({ label: 'API spec: token exists', ok: false, actual: '(missing)' })
  })
  it('masks its secrets, also ones that were passed in or kept under a plain name', async () => {
    const inner = flow('inner', { a: req('a', 'http://t/{{pin}}/{{code}}', { saves: [save('code')] }) }, ['start out a'], [v('pin', 'own-pin-1', true), v('code', 'old-code', true)])
    const main = flow('main', { a: call('inner', { pin: 'given-{{n}}' }, { plain: 'code' }), b: call('inner'), c: req('c', 'http://t/{{plain}}') }, ['start out a', 'a success b', 'b success c'], [v('n', '42')])
    const doc = ready([main, inner])
    const res = await runFlow({ doc, send: recorder(() => ({ json: { code: 'new-code', echo: 'given-42' } })).send })
    const safe = redactRun(res, allVariables(doc))
    expect(res.status).toBe('passed')
    expect(safe).not.toHaveProperty('secrets')
    for (const text of [JSON.stringify(safe), report('html', 'f', safe), report('junit', 'f', safe)]) expect(text).not.toMatch(/own-pin-1|old-code|new-code|given-42/)
  })
})

describe('flow files with other flows', () => {
  const inner = () => ({ ...LOGIN(), id: '0a1b2c3d' })
  const file = () => {
    const main = flow('main', { a: call('0a1b2c3d', { user: 'x' }, { token: 'token' }), b: req('use', 'http://t/{{token}}') }, ['start out a', 'a success b'])
    return exportFlow({ ...main, doc: withFlows(main.doc, () => inner()) })
  }
  it('include them without secrets, and run on their own', async () => {
    expect(file()).not.toContain('own-pass')
    expect(validateFlow(file())).toEqual({ errors: [], warnings: ['In the flow "LOGIN": Set a value before running: pw.'] })
    const r = recorder(() => ({ json: { token: 't' } }))
    await runFlow({ doc: prepareRun(importFlow(file()).doc, {}), vars: { pw: 'ci' }, send: r.send })
    expect(r.paths()).toEqual(['/login/x/ci', '/t'])
  })
  it('add each flow once, and find it again by its id', () => {
    const s = openStore(':memory:')
    const add = () => s.transaction(() => { const { flow, added } = s.addInnerFlows(importFlow(file())); return { ...s.addImported(flow), added } })
    const first = add()
    expect([first.added, s.flowList().map((f) => f.name)]).toEqual([['LOGIN'], ['LOGIN', 'MAIN']])
    expect(first.doc).not.toHaveProperty('flows')
    expect(s.collections().find((c) => c.name === 'LOGIN')!.ops).toHaveLength(1)
    s.patchFlow('0a1b2c3d', { name: 'Sign in' })
    const second = add()
    expect([second.added, s.flowList().map((f) => f.name)]).toEqual([[], ['MAIN', 'MAIN 2', 'Sign in']])
    const doc = prepareRun(s.flow(second.id)!.doc, { find: s.flow })
    expect(doc.flows!['0a1b2c3d'].name).toBe('Sign in')
    s.remove('0a1b2c3d')
    expect(prepareRun(s.flow(second.id)!.doc, { find: s.flow }).flows).toBeUndefined()
  })
  it('give hand-written ids a new one, because another file can use them too', () => {
    const given = { ...flow('main', { a: call('login') }, ['start out a']) }
    const { flow: linked, added } = splitFlows({ ...given, doc: withFlows(given.doc, () => LOGIN()) }, (id) => id === 'login')
    expect(added).toHaveLength(1)
    expect(added[0].id).toMatch(/^[0-9a-f]{8}$/)
    expect(linked.doc.nodes[1].data).toMatchObject({ flowId: added[0].id })
  })
  it('are checked with the block that runs them', () => {
    const check = (data: FlowData, others: Flow[], here: { id: string }[] = []) => {
      const main = flow('main', { a: data }, ['start out a'])
      return validateFlow(exportFlow({ ...main, doc: withFlows(main.doc, (id) => others.find((f) => f.id === id)) }), [], here).errors
    }
    const needs = flow('needs', { a: req('a', 'http://t/{{id}}') }, ['start out a'])
    expect(check(call('needs'), [needs])).toEqual(['In the flow "NEEDS": "a" uses {{id}}, which is not in variables and is not saved by any block.'])
    expect(check(call('needs', { id: '1' }), [needs])).toEqual([])
    expect(check(call('needs', { id: '1' }, { x: 'y' }), [needs])).toEqual(['"run needs" keeps "y", which the flow "NEEDS" does not save.'])
    expect(check(call(''), [])).toEqual([expect.stringContaining('choose the flow')])
    expect(check(call('gone'), [])).toEqual(['"run gone" runs the flow "gone", which is not in "flows".'])
    expect(check(call('gone'), [], [{ id: 'gone' }])).toEqual([])
    const circle = flow('main', { a: call('main') }, ['start out a'])
    const text = JSON.stringify({ flowprobe: 1, name: 'M', doc: withFlows(circle.doc, () => circle) })
    expect(validateFlow(text).errors).toEqual(['The flow "MAIN" runs itself. Remove the block that does this.'])
    expect(validateFlow(text.replace('"edges":[', '"edges":[1,')).broken).toBe(true)
    expect(validateFlow('{"flowprobe":1,"doc":{"nodes":[],"edges":[],"variables":[],"flows":{"a":{}}}}')).toMatchObject({ broken: true, errors: [expect.stringContaining('"a" in "flows"')] })
  })
})

it('lists what a flow can run, without circles and secret values', () => {
  const main = flow('main', { a: call('mid') }, [])
  const mid = flow('mid', { a: call('login', { user: '{{who}}' }, { t: 'token' }) }, [])
  const links = (id: string) => flowLinks(id, [main, mid, LOGIN()], [v('who', 'global')], '')
  expect(links('login')).toMatchObject({ flows: [], usedBy: ['MID'], names: [] })
  expect(links('mid').flows.map((f) => f.id)).toEqual(['login'])
  expect(links('main')).toMatchObject({ usedBy: [], names: expect.arrayContaining(['who', 'user', 'pw']), flows: [
    { id: 'mid', inputs: [{ name: 'who', value: 'global', secret: false, set: true }], outputs: ['t'] },
    { id: 'login', inputs: [{ name: 'user', value: 'ann', set: true }, { name: 'pw', secret: true, set: true }], outputs: ['token'] },
  ] })
  expect(JSON.stringify(links('main'))).not.toContain('own-pass')
})
