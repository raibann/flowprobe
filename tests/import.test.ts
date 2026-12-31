import { describe, expect, it } from 'vitest'
import { demoFlow, demoSpec } from '../server/demo.ts'
import { openStore } from '../server/db.ts'
import { parseCurl } from '../shared/curl.ts'
import { exportFlow, folderFromUrl, importFlow, unpackFlow } from '../shared/flowfile.ts'
import { parseOpenApi } from '../shared/openapi.ts'
import { parsePostman } from '../shared/postman.ts'
import { blocksOf, previewSync, syncFlow } from '../shared/sync.ts'
import { keepEdits } from '../shared/library.ts'
import type { Flow, FlowNode, RequestData } from '../shared/types.ts'
import { emptyRequest, requestNode } from '../shared/util.ts'

const v1 = parseOpenApi(JSON.stringify(demoSpec('http://h', false)))
const v2 = parseOpenApi(JSON.stringify(demoSpec('http://h', true)))
const flow = demoFlow('c1', v1, 'http://h')

describe('OpenAPI', () => {
  it('reads YAML with references, security and path parameters', () => {
    const c = parseOpenApi(`
openapi: 3.0.0
info: { title: T }
servers: [{ url: /v1 }]
security: [{ b: [] }]
components:
  securitySchemes: { b: { type: http, scheme: bearer } }
  schemas:
    Node: { type: object, properties: { name: { type: string }, child: { $ref: '#/components/schemas/Node' } } }
paths:
  /n/{id}:
    post:
      parameters: [{ name: id, in: path, required: true, schema: { type: string } }, { name: q, in: query, schema: { type: string } }]
      requestBody: { content: { application/json: { schema: { $ref: '#/components/schemas/Node' } } } }
`, 'http://x.test/docs/spec.yaml')
    const [op] = c.ops
    expect(op.request.url).toBe('{{baseUrl}}/n/{{id}}')
    expect(op.request.headers[0]).toMatchObject({ key: 'Authorization', value: 'Bearer {{accessToken}}' })
    expect(op.request.query[0]).toMatchObject({ key: 'q', enabled: false })
    expect(JSON.parse(op.request.body.text).name).toBe('string')
    expect(c.variables.find((v) => v.key === 'baseUrl')?.value).toBe('http://x.test/v1')
  })
  it('reads Swagger 2', () => {
    const c = parseOpenApi(JSON.stringify({ swagger: '2.0', info: { title: 'S' }, host: 'h.test', basePath: '/a', schemes: ['http'], paths: { '/f': { post: { consumes: ['multipart/form-data'], parameters: [{ name: 'file', in: 'formData', type: 'file' }] } } } }))
    expect(c.ops[0].request.body.mode).toBe('form')
    expect(c.variables[0].value).toBe('http://h.test/a')
  })
  it('rejects other documents', () => expect(() => parseOpenApi('{"a":1}')).toThrow('not an OpenAPI'))
})

describe('sync', () => {
  it('previews added, changed and removed endpoints', () => {
    const p = previewSync({ ...v1, id: 'c1', sourceUrl: null, updatedAt: '' }, v2, [flow])
    expect(p.added.map((x) => x.opKey)).toEqual(['deleteEvent'])
    expect(p.removed).toMatchObject([{ opKey: 'preview', usedIn: [flow.name] }])
    expect(p.changed.map((x) => x.opKey).sort()).toEqual(['createEvent', 'getEvent', 'getShare', 'listEvents', 'updateEvent'])
    expect(p.changed.find((x) => x.opKey === 'createEvent')?.changes).toEqual(['Body field "location" added', 'Response schema for 201 changed'])
  })
  it('keeps edits, checks, saved variables and connections', () => {
    const next = syncFlow(flow, 'c1', v2)!
    const get = (id: string) => next.doc.nodes.find((n) => n.id === id)!.data as RequestData
    expect(JSON.parse(get('createEvent').request.body.text)).toEqual({ title: 'Team meeting', startsAt: '2026-01-01T09:00:00Z', location: 'Room 4' })
    expect(get('createEvent').saves).toHaveLength(1)
    expect(get('createEvent').checks).toHaveLength(1)
    expect(get('preview').missing).toBe(true)
    expect(next.doc.edges).toEqual(flow.doc.edges)
    expect(syncFlow(next, 'c1', v2)).toBeUndefined()
    expect(get('createEvent').base).toBeDefined()
    expect((syncFlow(next, 'c1', v1)!.doc.nodes.find((n) => n.id === 'preview')!.data as RequestData).missing).toBe(false)
  })
})

it('reads Postman folders, inherited auth, path variables and bodies', () => {
  const c = parsePostman(JSON.stringify({
    info: { name: 'P' }, variable: [{ key: 'baseUrl', value: 'http://p' }], auth: { type: 'bearer', bearer: [{ key: 'token', value: '{{accessToken}}' }] },
    item: [{ name: 'Events', item: [{ name: 'Get', request: { method: 'GET', url: { raw: '{{baseUrl}}/events/:id?x=1', query: [{ key: 'x', value: '1', disabled: true }], variable: [{ key: 'id' }] } } }, { name: 'Login', request: { auth: { type: 'noauth' }, method: 'POST', url: '{{baseUrl}}/login', body: { mode: 'raw', raw: '{"a":1}' } } }] }],
  }))
  expect(c.ops[0]).toMatchObject({ folder: 'Events', request: { url: '{{baseUrl}}/events/{{id}}', query: [{ key: 'x', enabled: false }], headers: [{ value: 'Bearer {{accessToken}}' }] } })
  expect(c.ops[1].request).toMatchObject({ headers: [], body: { mode: 'json' } })
})

describe('cURL', () => {
  it('reads multi-line commands with quotes', () => {
    const { request } = parseCurl(`curl 'https://a.test/x?y=1' \\\n  -H 'Content-Type: application/json' --data-raw '{"n":"it'\\''s"}'`)
    expect(request).toMatchObject({ method: 'POST', url: 'https://a.test/x', query: [{ key: 'y', value: '1' }], body: { mode: 'json' } })
    expect(JSON.parse(request.body.text)).toEqual({ n: "it's" })
  })
  it('reads short options, user and form data', () => {
    expect(parseCurl('curl -XPUT -u a:b a.test -F f=@x.png -F t=1').request).toMatchObject({ method: 'PUT', url: 'http://a.test', headers: [{ value: 'Basic YTpi' }], body: { mode: 'form', fields: [{ key: 'f', value: '' }, { key: 't', value: '1' }] } })
  })
  it('explains bad input', () => {
    expect(() => parseCurl('wget x')).toThrow('start with "curl"')
    expect(() => parseCurl("curl 'x")).toThrow('unclosed quote')
  })
})

it('round-trips flows through files and the database, without secrets in files', () => {
  const text = exportFlow(flow)
  expect(text).not.toContain('demo-password')
  expect(importFlow(text).doc.nodes).toEqual(flow.doc.nodes)
  const db = openStore(':memory:')
  db.create(flow)
  expect(db.flow('demo')).toEqual(flow)
  const run = { status: 'passed' as const, startedAt: '2026-01-01', durationMs: 1, steps: [], variables: {} }
  const id = db.saveRun(flow, run, 'cli')
  expect(db.run(id)?.result).toEqual(run)
  db.remove('demo')
  expect(db.run(id)).toBeUndefined()
  db.close()
})

describe('requests of an imported flow file', () => {
  const block = (id: string, method: string, url: string, extra: object = {}): FlowNode =>
    ({ id, type: 'request', position: { x: 0, y: 0 }, data: requestNode(id, { ...emptyRequest(), method, url }, extra) })
  const flow = (nodes: FlowNode[]): Flow => ({ id: 'f', name: 'F', doc: { nodes, edges: [], parallel: false, variables: [{ id: '1', key: 'key', value: 'hunter2', secret: true }] } })

  it('go into folders, once per endpoint, and stay linked to their blocks', () => {
    const { flow: out, content } = unpackFlow(flow([
      block('Log in', 'POST', '{{baseUrl}}/api/v1/auth/login', { folder: 'Users/ Auth', ref: { collectionId: 'elsewhere', opKey: 'x' }, missing: true }),
      block('Wrong password', 'POST', '{{baseUrl}}/api/v1/auth/login?x=1'),
      block('Items', 'GET', 'https://a.example/order-items/{{id}}'),
    ]), 'c')
    expect(content.ops.map((o) => [o.folder, o.name, o.own])).toEqual([['Users / Auth', 'Log in', true], ['Order items', 'Items', true]])
    const data = out.doc.nodes.map((n) => n.data as RequestData)
    expect(data.map((d) => d.ref)).toEqual([0, 0, 1].map((i) => ({ collectionId: 'c', opKey: content.ops[i].opKey })))
    expect(data[0]).not.toHaveProperty('folder')
    expect(data[0]).not.toHaveProperty('missing')
    expect(JSON.stringify(content)).not.toContain('hunter2')
    // A later sync leaves these requests and their blocks alone.
    expect(syncFlow(out, 'c', keepEdits(content, { ...content, ops: [] }))).toBeUndefined()
  })
  it('keep their folders when the flow is exported again', () => {
    const { flow: out, content } = unpackFlow(flow([block('A', 'GET', '{{baseUrl}}/a', { folder: 'One / Two' }), block('B', 'GET', '{{baseUrl}}/b', { folder: '' })]), 'c')
    const again = importFlow(exportFlow(out, [{ ...content, id: 'c', sourceUrl: null, updatedAt: '' }]))
    expect(unpackFlow(again, 'd').content.ops[0].folder).toBe('One / Two')
  })
  it('get a folder from the URL when the file has none', () => {
    expect(['{{baseUrl}}/open-api/v2/facilities/update', 'http://x:3000/health', '{{baseUrl}}', '{{baseUrl}}/{{id}}/pay_now?a=b'].map(folderFromUrl)).toEqual(['Facilities', 'Health', '', 'Pay now'])
  })
})

it('finds the blocks that already send a request', () => {
  const c = { ...v1, id: 'c1', sourceUrl: null, updatedAt: '' }
  const op = c.ops.find((o) => o.request.url.includes('{{') && o.request.method === 'PUT')!
  const at = (id: string, method: string, url: string, extra: object = {}): FlowNode => ({ id, type: 'request', position: { x: 0, y: 0 }, data: requestNode(id, { ...emptyRequest(), method, url }, extra) })
  const path = op.request.url.replace('{{baseUrl}}', '').replace(/\{\{[^{}]+\}\}/g, '{{other}}')
  const nodes = [
    at('linked', 'GET', 'http://edited', { ref: { collectionId: 'c1', opKey: op.opKey } }),
    at('unlinked', 'PUT', `http://h${path}?x=1`),
    at('other method', 'GET', `http://h${path}`),
    at('other collection', 'PUT', `http://h${path}`, { ref: { collectionId: 'c2', opKey: op.opKey } }),
  ]
  expect(blocksOf(c, op, 'c1', nodes).map((n) => n.id)).toEqual(['linked', 'unlinked'])
  // In the flow of another API, the same path is not the same request.
  expect(blocksOf(c, op, 'c2', nodes).map((n) => n.id)).toEqual(['linked'])
})
