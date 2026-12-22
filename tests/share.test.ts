import { expect, test } from 'vitest'
import { placeOp, syncFlow } from '../shared/sync.ts'
import type { Collection, Flow } from '../shared/types.ts'
import { emptyRequest, requestNode, startDoc } from '../shared/util.ts'

const api = (id: string, name: string, baseUrl: string, path = '/login'): Collection => ({
  id, name, kind: 'openapi', sourceUrl: null, updatedAt: '', warnings: [], variables: [{ key: 'baseUrl', value: baseUrl }],
  ops: [{ opKey: 'k', name: 'Login', folder: '', request: { ...emptyRequest(), url: `{{baseUrl}}${path}` } }],
})
const home = api('home', 'Orders', 'http://orders')
const auth = api('auth', 'Auth API', 'http://auth')
const doc = { nodes: [], variables: [{ id: '1', key: 'baseUrl', value: 'http://orders', secret: false }] }

test('a shared request keeps calling its own server', () => {
  const placed = placeOp(auth, auth.ops[0], home, doc)
  expect(placed.request.url).toBe('{{Auth_API_baseUrl}}/login')
  expect(placed.variables).toEqual([{ key: 'Auth_API_baseUrl', value: 'http://auth' }])
})

test('own requests and APIs at the same address use baseUrl', () => {
  expect(placeOp(home, home.ops[0], home, doc)).toMatchObject({ request: { url: '{{baseUrl}}/login' }, variables: [] })
  const same = api('same', 'Same', 'http://orders')
  expect(placeOp(same, same.ops[0], home, doc)).toMatchObject({ request: { url: '{{baseUrl}}/login' }, variables: [] })
})

test('two collections with one name do not share an address, and an edited address is reused', () => {
  const taken = { nodes: [], variables: [{ id: '1', key: 'Auth_API_baseUrl', value: 'http://else', secret: false }] }
  expect(placeOp(auth, auth.ops[0], home, taken).ref.address).toBe('Auth_API_baseUrl_2')
  const { request, variables: _, ...link } = placeOp(auth, auth.ops[0], home, doc)
  const nodes = [{ id: 'n', type: 'request' as const, position: { x: 0, y: 0 }, data: requestNode('Login', request, link) }]
  expect(placeOp(auth, auth.ops[0], home, { nodes, variables: taken.variables })).toMatchObject({ ref: { address: 'Auth_API_baseUrl' }, variables: [] })
})

test('syncing a moved endpoint keeps the shared address', () => {
  const { request, variables: _, ...link } = placeOp(auth, auth.ops[0], home, doc)
  const flow: Flow = { id: 'f', name: 'F', doc: { ...startDoc(), nodes: [{ id: 'n', type: 'request', position: { x: 0, y: 0 }, data: requestNode('Login', request, link) }] } }
  const data = syncFlow(flow, 'auth', api('auth', 'Auth API', 'http://auth', '/v2/login'))!.doc.nodes[0].data
  expect(data.kind === 'request' && data.request.url).toBe('{{Auth_API_baseUrl}}/v2/login')
})
