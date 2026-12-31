import { describe, expect, it } from 'vitest'
import { compare, runFlow } from '../shared/engine.ts'
import { redact } from '../shared/redact.ts'
import { report } from '../shared/report.ts'
import { renderJson, usedVariables } from '../shared/template.ts'
import type { FlowDoc, FlowNode, NodeData, PreparedRequest, RequestData, ResponseData, Sender } from '../shared/types.ts'
import { emptyRequest, getPath, requestNode } from '../shared/util.ts'

const ok = (body: unknown, status = 200): ResponseData => ({ status, statusText: '', headers: [['x-id', 'h1']], body: JSON.stringify(body), size: 1 })
const req = (name: string, url = `http://t/${name}`, extra: Partial<RequestData> = {}) => requestNode(name, { ...emptyRequest(), url }, extra)
const save = (variable: string, path: string) => ({ id: variable, variable, source: 'body' as const, path })
function flow(nodes: Record<string, [NodeData, number?]>, edges: string[], extra: Partial<FlowDoc> = {}): FlowDoc {
  return {
    nodes: [{ id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { kind: 'start' } }, ...Object.entries(nodes).map(([id, [data, y = 0]]): FlowNode => ({ id, type: data.kind, position: { x: 0, y }, data }))],
    edges: edges.map((e) => { const [source, sourceHandle, target] = e.split(' '); return { id: e, source, sourceHandle, target } }),
    variables: [], parallel: false, ...extra,
  }
}
const recorder = (answer: (r: PreparedRequest) => ResponseData | Promise<ResponseData> = () => ok({})) => {
  const sent: PreparedRequest[] = []
  const send: Sender = async (r) => { sent.push(r); return answer(r) }
  return { sent, send, paths: () => sent.map((r) => new URL(r.url).pathname) }
}

describe('engine', () => {
  it('runs a whole branch before the next, sharing saved variables', async () => {
    const r = recorder(() => ok({ data: { token: 'abc' } }))
    const upload = req('upload')
    upload.request.headers = [{ id: '1', key: 'Authorization', value: 'Bearer {{token}}', enabled: true }]
    const res = await runFlow({ doc: flow({ up: [upload, 100], login: [req('login', undefined, { saves: [save('token', 'data.token')] }), 0], next: [req('next'), 0] }, ['start out up', 'start out login', 'login success next']), send: r.send })
    expect(r.paths()).toEqual(['/login', '/next', '/upload'])
    expect(r.sent[2].headers).toEqual([['Authorization', 'Bearer abc']])
    expect(res.status).toBe('passed')
  })
  it('follows Fail on 4xx, still marks the run failed, and continues other branches', async () => {
    const r = recorder((q) => ok({}, q.url.endsWith('/a') ? 500 : 200))
    const res = await runFlow({ doc: flow({ a: [req('a'), 0], good: [req('good')], bad: [req('bad')], b: [req('b'), 9] }, ['start out a', 'a success good', 'a fail bad', 'start out b']), send: r.send })
    expect(r.paths()).toEqual(['/a', '/bad', '/b'])
    expect(res.status).toBe('failed')
  })
  it('lets a status check expect an error status', async () => {
    const r = recorder(() => ok({}, 401))
    const res = await runFlow({ doc: flow({ a: [req('a', undefined, { checks: [{ id: 'c', source: 'status', path: '', op: 'eq', value: '401' }] })] }, ['start out a']), send: r.send })
    expect(res.status).toBe('passed')
  })
  it('fails clearly on unset variables and missing saved fields, without sending the first', async () => {
    const r = recorder()
    const res = await runFlow({ doc: flow({ a: [req('a', 'http://t/{{nope}}'), 0], b: [req('b', undefined, { saves: [save('x', 'data.id')] }), 9] }, ['start out a', 'start out b']), send: r.send })
    expect(r.paths()).toEqual(['/b'])
    expect(res.steps[0].error).toContain('"nope" has no value')
    expect(res.steps[1].error).toContain('no field "data.id"')
  })
  it('loops over a saved list, then follows Done', async () => {
    const r = recorder((q) => ok(q.url.endsWith('/list') ? { items: [{ id: 1 }, { id: 2 }] } : {}))
    const doc = flow({
      list: [req('list', undefined, { saves: [save('items', 'items')] })], loop: [{ kind: 'loop', name: 'L', mode: 'list', source: '{{items}}', item: 'it' }],
      each: [req('each', 'http://t/{{it.id}}/{{index}}')], end: [req('end')],
    }, ['start out list', 'list success loop', 'loop each each', 'loop done end'])
    const res = await runFlow({ doc, send: r.send })
    expect(r.paths()).toEqual(['/list', '/1/0', '/2/1', '/end'])
    expect(res.steps.map((s) => s.iteration)).toEqual([undefined, undefined, '1/2', '2/2', undefined])
  })
  it('takes the matching side of a condition', async () => {
    const r = recorder()
    const doc = flow({ c: [{ kind: 'condition', name: 'C', left: '{{n}}', op: 'gt', right: '9' }], y: [req('y')], n: [req('n')] }, ['start out c', 'c true y', 'c false n'], { variables: [{ id: 'n', key: 'n', value: '10', secret: false }] })
    await runFlow({ doc, send: r.send })
    expect(r.paths()).toEqual(['/y'])
  })
  it('rejects circular connections', async () => {
    const r = recorder()
    const res = await runFlow({ doc: flow({ a: [req('a')], b: [req('b')] }, ['start out a', 'a success b', 'b success a']), send: r.send })
    expect(res.status).toBe('failed')
    expect(res.error).toContain('circular')
    expect(r.sent).toHaveLength(0)
  })
  it('stops during a delay', async () => {
    const abort = new AbortController()
    const r = recorder()
    setTimeout(() => abort.abort(), 20)
    const res = await runFlow({ doc: flow({ d: [{ kind: 'delay', name: 'D', ms: '60000' }], a: [req('a')] }, ['start out d', 'd done a']), send: r.send, signal: abort.signal })
    expect(res.status).toBe('stopped')
    expect(r.sent).toHaveLength(0)
  })
  describe('trying again', () => {
    const done = [{ id: 'c', source: 'body' as const, path: 'state', op: 'eq' as const, value: 'done' }]
    const one = (extra: Partial<RequestData>, url?: string) => flow({ a: [req('a', url, extra)], good: [req('good')], bad: [req('bad')] }, ['start out a', 'a success good', 'a fail bad'])
    it('sends the same request until the checks pass, and reports each try', async () => {
      let n = 0
      const r = recorder(() => ok({ state: ++n < 3 ? 'busy' : 'done', n }))
      const seen: (string | undefined)[] = []
      const res = await runFlow({ doc: one({ checks: done, saves: [save('n', 'n')], retry: { tries: 5, waitMs: 1 } }, 'http://t/a/{{$guid}}'), send: r.send, emit: (e) => { if (e.type === 'step' && e.step.nodeId === 'a') seen.push(e.step.detail) } })
      expect(new Set(r.sent.slice(0, 3).map((q) => q.url)).size).toBe(1)
      expect(r.paths()[3]).toBe('/good')
      expect(res).toMatchObject({ status: 'passed', variables: { n: 3 } })
      expect(res.steps).toHaveLength(2)
      expect(seen).toEqual([undefined, 'Try 1 of 5', 'Try 2 of 5', 'Try 2 of 5', 'Try 3 of 5', 'Passed on try 3 of 5'])
    })
    it('follows Fail once, after the last try', async () => {
      const r = recorder(() => ok({ state: 'busy' }))
      const res = await runFlow({ doc: one({ checks: done, retry: { tries: 2, waitMs: 1 } }), send: r.send })
      expect(r.paths()).toEqual(['/a', '/a', '/bad'])
      expect(res).toMatchObject({ status: 'failed', steps: [{ detail: 'Failed after 2 tries' }, {}] })
    })
    it('recovers from a lost connection, and clears its error', async () => {
      let n = 0
      const r = recorder(() => { if (!n++) throw new Error('refused'); return ok({}) })
      const res = await runFlow({ doc: one({ retry: { tries: 2, waitMs: 1 } }), send: r.send })
      expect(res.status).toBe('passed')
      expect(res.steps[0].error).toBeUndefined()
    })
    it('does not send again when the block itself is wrong', async () => {
      const r = recorder()
      const res = await runFlow({ doc: one({ checks: [{ ...done[0], value: '{{nope}}' }], retry: { tries: 5, waitMs: 1 } }), send: r.send })
      expect(r.paths()).toEqual(['/a', '/bad'])
      expect(res.steps[0].error).toContain('"nope" has no value')
      const bad = await runFlow({ doc: one({ retry: { tries: 0, waitMs: 1 } }), send: r.send })
      expect(bad.steps[0].error).toContain('number of tries')
    })
    it('stops while it waits', async () => {
      const abort = new AbortController()
      const r = recorder(() => { setTimeout(() => abort.abort(), 10); return ok({ state: 'busy' }) })
      const res = await runFlow({ doc: one({ checks: done, retry: { tries: 5, waitMs: 60_000 } }), send: r.send, signal: abort.signal })
      expect(res).toMatchObject({ status: 'stopped', steps: [{ error: 'Stopped' }] })
      expect(r.sent).toHaveLength(1)
    })
  })
  it('starts branches together in parallel mode', async () => {
    let active = 0, peak = 0
    const r = recorder(async () => { peak = Math.max(peak, ++active); await new Promise((s) => setTimeout(s, 10)); active--; return ok({}) })
    await runFlow({ doc: flow({ a: [req('a')], b: [req('b')] }, ['start out a', 'start out b'], { parallel: true }), send: r.send })
    expect(peak).toBe(2)
  })
})

describe('values', () => {
  it('escapes JSON strings and keeps types outside quotes', () => {
    expect(JSON.parse(renderJson('{"a":"x {{s}}","b":{{n}},"c":{{o}}}', { s: 'q"\n', n: 3, o: { z: 1 } }))).toEqual({ a: 'x q"\n', b: 3, c: { z: 1 } })
  })
  it('reads paths, compares numbers and finds variables', () => {
    expect(getPath({ a: [{ b: 1 }] }, 'a[0].b')).toBe(1)
    expect(getPath({}, 'constructor')).toBeUndefined()
    expect(compare('lt', 9, '10')).toBe(true)
    expect(compare('lt', undefined, '10')).toBe(false)
    expect(usedVariables(req('a', '{{baseUrl}}/{{item.id}}/{{$guid}}'))).toEqual(['baseUrl', 'item'])
  })
})

it('keeps secrets out of stored results and reports', async () => {
  const doc = flow({ a: [req('a', 'http://t/{{pw}}', { saves: [save('accessToken', 'accessToken')] })], b: [req('b', 'http://t/{{accessToken}}')] }, ['start out a', 'a success b'], { variables: [{ id: 'p', key: 'pw', value: 'hunter22', secret: true }] })
  const r = recorder(() => ok({ accessToken: 'tok-12345', refreshToken: 'ref-98765', echo: 'hunter22' }))
  const safe = redact(await runFlow({ doc, send: r.send }), doc.variables)
  for (const text of [JSON.stringify(safe), report('html', 'f', safe), report('junit', 'f', safe)]) expect(text).not.toMatch(/hunter22|tok-12345|ref-98765/)
})
