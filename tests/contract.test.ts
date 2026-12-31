import { describe, expect, it } from 'vitest'
import { demoFlow, demoSpec } from '../server/demo.ts'
import { checkContract, joinSchemas } from '../shared/contract.ts'
import { runFlow } from '../shared/engine.ts'
import { exportFlow, importFlow, replaceFlow, unpackFlow } from '../shared/flowfile.ts'
import { editLibrary, keepEdits } from '../shared/library.ts'
import { parseOpenApi } from '../shared/openapi.ts'
import { linkedOp, previewSync, withContracts } from '../shared/sync.ts'
import type { Collection, FlowDoc, ImportedCollection, RequestData, ResponseData } from '../shared/types.ts'
import { requestNode, startDoc } from '../shared/util.ts'
import { validateFlow } from '../shared/validate.ts'

const res = (body: unknown, status = 200, type = 'application/json'): ResponseData => {
  const text = typeof body === 'string' ? body : JSON.stringify(body)
  return { status, statusText: '', headers: [['content-type', type]], body: text, size: text.length }
}
const spec = (responses: object, { schemas = {}, openapi = '3.0.3' }: { schemas?: object; openapi?: string } = {}) =>
  parseOpenApi(JSON.stringify({ openapi, info: { title: 'T' }, servers: [{ url: 'http://t' }], components: { schemas }, paths: { '/x/{id}': { get: { operationId: 'x', responses } } } }))
const json = (schema: unknown) => ({ content: { 'application/json': { schema } } })
const check = (c: ImportedCollection, r: ResponseData) => {
  let body: unknown
  try { body = JSON.parse(r.body) } catch {}
  return checkContract(c.ops[0].responses ?? {}, c.schemas ?? {}, r, body)
}
/** The failed checks as text. */
const problems = (schema: unknown, body: unknown, more: object = {}, openapi?: string) =>
  check(spec({ 200: json(schema) }, { schemas: more, openapi }), res(JSON.stringify(body))).filter((c) => !c.ok).map((c) => `${c.label.replace('API spec: ', '')} (${c.actual})`)
const asCollection = (c: ImportedCollection, id = 'c'): Collection => ({ ...c, id, sourceUrl: null, updatedAt: '' })

describe('response schemas', () => {
  it('find missing fields, wrong types and values that are not allowed', () => {
    const schema = { type: 'object', required: ['id', 'state'], properties: { id: { type: 'integer' }, state: { type: 'string', enum: ['open', 'paid'] }, price: { type: 'number', minimum: 0, exclusiveMaximum: true, maximum: 10 }, tags: { type: 'array', maxItems: 1, items: { type: 'string' } } } }
    expect(problems(schema, { id: 1, state: 'open', price: 9.5, tags: ['a'], extra: 1 })).toEqual([])
    expect(problems(schema, { id: '1', price: 10, tags: ['a', 2] })).toEqual([
      'state exists ((missing))', 'id is a whole number ("1")', 'price is less than 10 (10)', 'tags has at most 1 items (a list of 2)', 'tags[1] is a string (2)',
    ])
    expect(problems(schema, { id: 1, state: 'gone' })).toEqual(['state is one of "open", "paid" ("gone")'])
    expect(problems(schema, [])).toEqual(['body is an object (a list of 0)'])
  })
  it('report the same mistake in a list once, and stop after ten', () => {
    const schema = { type: 'array', items: { type: 'object', properties: { id: { type: 'string' } } } }
    expect(problems(schema, [{ id: 1 }, { id: 'a' }, { id: 3 }, { id: 4 }])).toEqual(['[0].id is a string (1, and 2 more like it)'])
    const wide = Object.fromEntries(Array.from({ length: 13 }, (_, i) => [`f${i}`, { type: 'string' }]))
    const many = problems({ properties: wide }, Object.fromEntries(Object.keys(wide).map((k) => [k, 0])))
    expect(many).toHaveLength(11)
    expect(many.at(-1)).toBe('no other differences (3 more)')
  })
  it('follow references, also to themselves', () => {
    const more = { Node: { type: 'object', required: ['name'], properties: { name: { type: 'string' }, child: { $ref: '#/components/schemas/Node' } } }, Loop: { allOf: [{ $ref: '#/components/schemas/Loop' }] } }
    expect(problems({ $ref: '#/components/schemas/Node' }, { name: 'a', child: { name: 'b', child: {} } }, more)).toEqual(['child.child.name exists ((missing))'])
    expect(problems({ $ref: '#/components/schemas/Loop' }, 1, more)).toEqual([])
  })
  it('allow null as OpenAPI 3.0 and 3.1 write it', () => {
    const more = { A: { type: 'object', required: ['n'], properties: { n: { type: 'number' } } } }
    const ref = { $ref: '#/components/schemas/A' }
    for (const schema of [{ type: 'string', nullable: true }, { allOf: [ref], nullable: true }, { ...ref, nullable: true }]) expect(problems(schema, null, more)).toEqual([])
    for (const schema of [{ type: ['string', 'null'] }, { anyOf: [ref, { type: 'null' }] }]) expect(problems(schema, null, more, '3.1.0')).toEqual([])
    expect(problems({ type: 'string' }, null)).toEqual(['body is a string (null)'])
    expect(problems({ anyOf: [ref, { type: 'null' }] }, { n: 'x' }, more, '3.1.0')).toEqual(['n is a number ("x")'])
  })
  it('combine schemas', () => {
    const a = { type: 'object', required: ['a'], properties: { a: { type: 'string' } } }
    const b = { type: 'object', required: ['b'], properties: { b: { type: 'string' } } }
    expect(problems({ allOf: [a, b] }, { a: '' })).toEqual(['b exists ((missing))'])
    expect(problems({ oneOf: [a, b] }, { b: '' })).toEqual([])
    expect(problems({ oneOf: [a, b] }, { a: '', b: '' })).toEqual(['body matches exactly one of the 2 schemas in the spec (2 that match)'])
    expect(problems({ anyOf: [a, b] }, { a: '', b: '' })).toEqual([])
    expect(problems({ anyOf: [a, b] }, {})).toEqual(['body matches one of the 2 schemas in the spec (an object)'])
  })
  it('know extra fields, maps, formats and patterns', () => {
    expect(problems({ properties: { a: {} }, additionalProperties: false }, { a: 1, 'b c': 2 })).toEqual(['["b c"] is not sent (2)'])
    expect(problems({ additionalProperties: { type: 'integer' } }, { a: 1, b: 'x' })).toEqual(['b is a whole number ("x")'])
    expect(problems({ properties: { at: { type: 'string', format: 'date-time' }, id: { type: 'string', format: 'uuid' }, code: { type: 'string', pattern: '^[A-Z]+$' }, odd: { type: 'string', pattern: '(' } } }, { at: 'today', id: '1', code: 'a', odd: 'x' })).toEqual(['at is a date and time ("today")', 'id is a UUID ("1")', 'code matches ^[A-Z]+$ ("a")'])
    expect(problems({ type: 'string', format: 'date-time' }, '2026-01-01T09:00:00.123')).toEqual([])
  })
  it('never print tokens, and do not expect fields that are only sent', () => {
    expect(problems({ properties: { accessToken: { type: 'integer' }, passwords: { type: 'array', items: { type: 'integer' } } } }, { accessToken: 'hunter2', passwords: ['hunter3'] })).toEqual(['accessToken is a whole number (a string)', 'passwords[0] is a whole number (a string)'])
    expect(problems({ required: ['password'], properties: { password: { type: 'string', writeOnly: true } } }, {})).toEqual([])
  })
  it('are chosen by status, and only for JSON', () => {
    const c = spec({ 200: json({ type: 'object' }), '4XX': json({ type: 'string' }), 204: { description: 'Empty' }, default: json({ type: 'number' }) })
    expect(check(c, res('', 204))).toEqual([])
    expect(check(c, res('"x"', 404))).toEqual([{ label: 'API spec: body matches status 404', ok: true, actual: '' }])
    expect(check(c, res('"x"', 500))[0].ok).toBe(false)
    expect(check(spec({ 200: json({}) }), res('{}', 201))).toEqual([])
    expect(check(c, res('<html>', 200, 'text/html'))).toEqual([{ label: 'API spec: body is JSON', ok: false, actual: 'text/html' }])
    const either = spec({ 200: { content: { 'text/plain': { schema: { type: 'string' } }, 'application/json': { schema: { type: 'string' } } } } })
    expect(check(either, res('hello', 200, 'text/plain'))).toEqual([])
    expect(check(either, res('1'))[0].ok).toBe(false)
    expect(spec({ 200: { content: { 'image/png': {} } } }).ops[0].responses).toBeUndefined()
  })
  it('are read from Swagger 2', () => {
    const c = parseOpenApi(JSON.stringify({ swagger: '2.0', info: { title: 'S' }, host: 'h', definitions: { A: { type: 'object', properties: { n: { type: 'integer', 'x-nullable': true }, s: { type: 'string', description: 'long' } } } }, paths: { '/a': { get: { responses: { 200: { schema: { $ref: '#/definitions/A' } } } } }, '/f': { get: { produces: ['application/pdf'], responses: { 200: { schema: { type: 'file' } } } } } } }))
    expect(c.schemas).toEqual({ '#/definitions/A': { type: 'object', properties: { n: { type: 'integer', nullable: true }, s: { type: 'string' } } } })
    expect(check(c, res({ n: null, s: 1 })).map((x) => x.label)).toEqual(['API spec: s is a string'])
    expect(c.ops[1].responses).toBeUndefined()
  })
})

describe('a run', () => {
  const c = asCollection(spec({ 200: json({ type: 'object', required: ['id'] }) }))
  const op = c.ops[0]
  const doc = (extra: Partial<RequestData> = {}, url = 'http://t/x/5', method = 'GET'): FlowDoc => ({
    ...startDoc(), nodes: [...startDoc().nodes, { id: 'a', type: 'request', position: { x: 0, y: 0 }, data: requestNode('A', { ...op.request, url, method }, { ref: { collectionId: 'c', opKey: 'x' }, saves: [{ id: 's', variable: 'v', source: 'body', path: 'name' }], ...extra }) }],
    edges: [{ id: 'e', source: 'start', sourceHandle: 'out', target: 'a' }],
  })
  const run = (d: FlowDoc, body: unknown = { name: 'n' }) => runFlow({ doc: withContracts(d, [c]), send: async () => res(body) })

  it('checks linked requests by itself, unless that is turned off', async () => {
    const bad = await run(doc())
    expect(bad).toMatchObject({ status: 'failed', steps: [{ port: 'fail', checks: [{ ok: true }, { label: 'API spec: id exists', ok: false, actual: '(missing)' }] }] })
    expect(bad.variables).toEqual({})
    expect((await run(doc(), { id: 1, name: 'n' })).status).toBe('passed')
    expect((await run(doc({ skipSpec: true }))).status).toBe('passed')
  })
  it('can be turned off for a whole collection, also after a sync', async () => {
    const off = editLibrary(c, { do: 'checkSpec', on: false })
    const runWith = async (x: Collection) => (await runFlow({ doc: withContracts(doc(), [x]), send: async () => res({ name: 'n' }) })).status
    expect(await runWith(off)).toBe('passed')
    expect(withContracts(doc(), [off])).toEqual(doc())
    expect(await runWith(asCollection(keepEdits(off, c)))).toBe('passed')
    // Its schemas stay, so turning it on needs no new sync.
    expect(await runWith(asCollection(JSON.parse(JSON.stringify(editLibrary(off, { do: 'checkSpec', on: true })))))).toBe('failed')
    // Another collection in the same flow keeps its checks.
    const d = doc()
    d.nodes.push({ ...structuredClone(d.nodes[1]), id: 'b' })
    ;(d.nodes[2].data as RequestData).ref!.collectionId = 'd'
    expect(withContracts(d, [off, { ...c, id: 'd' }]).nodes.map((n) => 'responses' in n.data)).toEqual([false, false, true])
  })
  it('tries again until the response matches', async () => {
    let n = 0
    const r = await runFlow({ doc: withContracts(doc({ retry: { tries: 3, waitMs: 0 } }), [c]), send: async () => res({ name: 'n', ...(++n > 1 && { id: 1 }) }) })
    expect([r.status, n]).toEqual(['passed', 2])
  })
  it('leaves requests alone that were edited to call something else', () => {
    const linked = (url: string, method?: string) => Boolean(linkedOp(doc({}, url, method).nodes[1].data as RequestData, [c]))
    expect(['{{other}}/x/{{y}}?q=1', 'http://t/x/5', 'http://t/v1/x/5'].map((u) => linked(u))).toEqual([true, true, true])
    expect(['{{baseUrl}}/y/5', '{{baseUrl}}/v1/x/5', '{{baseUrl}}/x'].map((u) => linked(u))).toEqual([false, false, false])
    expect(linked('{{baseUrl}}/x/5', 'POST')).toBe(false)
  })
  it('keeps two APIs with equal schema names apart', () => {
    const named = (type: string, id: string) => asCollection(spec({ 200: json({ $ref: '#/components/schemas/A' }) }, { schemas: { A: { type } } }), id)
    const [one, two] = [named('string', 'c'), named('number', 'd')]
    const d = doc()
    d.nodes.push({ ...structuredClone(d.nodes[1]), id: 'b' })
    ;(d.nodes[2].data as RequestData).ref!.collectionId = 'd'
    const out = withContracts(d, [one, two])
    const results = out.nodes.slice(1).map((n) => checkContract((n.data as RequestData).responses!, out.schemas!, res('"text"'), 'text')[0].ok)
    expect(results).toEqual([true, false])
    expect(joinSchemas({ a: true }, { a: true }).schemas).toEqual({ a: true })
  })
})

describe('schemas travel', () => {
  const v1 = asCollection(parseOpenApi(JSON.stringify(demoSpec('http://h', false))))
  const flow = demoFlow('c', v1, 'http://h')
  const file = exportFlow({ ...flow, doc: withContracts(flow.doc, [v1]) }, [v1])

  it('in a flow file, which stays valid, and into the collection made from it', () => {
    expect(validateFlow(file).errors).toEqual([])
    const { flow: out, content } = unpackFlow(importFlow(file), 'n')
    expect(JSON.stringify(out)).not.toMatch(/"(responses|schemas)":/)
    const login = content.ops.find((o) => o.name === 'User login')!
    expect(checkContract(login.responses!, content.schemas!, res({}), { data: { accessToken: 'a' } })[0].label).toBe('API spec: data.refreshToken exists')
    // The spec's own requests are kept when the file goes into its collection.
    expect(replaceFlow(flow, v1, importFlow(file))).toMatchObject({ ops: v1.ops, schemas: v1.schemas })
    expect(validateFlow(file.replace(/"responses": \{/, '"responses": 1, "x": {')).errors[0]).toMatch('responses must be an object')
  })
  it('through a sync, also to an older collection and for copies', () => {
    const old = asCollection({ ...v1, schemas: undefined, ops: v1.ops.map(({ responses: _, ...o }) => o) })
    expect(previewSync(old, v1, []).changed.find((o) => o.opKey === 'health')?.changes).toEqual(['Response schema for 200 added'])
    expect(previewSync(v1, v1, []).changed).toEqual([])
    const copied = editLibrary(v1, { do: 'duplicate', key: 'getEvent' })
    const next = keepEdits(copied, { ...v1, ops: v1.ops.filter((o) => o.opKey === 'health'), schemas: {} })
    const copy = next.ops.find((o) => o.own)!
    expect(checkContract(copy.responses!, next.schemas!, res({}), { data: {} }).map((x) => x.label)).toEqual(['API spec: data.id exists', 'API spec: data.title exists'])
    expect(Object.keys(next.schemas!)).toEqual(['#/components/schemas/Event'])
  })
})
