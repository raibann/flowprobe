import { expect, test } from 'vitest'
import { demoFlow, demoSpec } from '../server/demo.ts'
import { openStore } from '../server/db.ts'
import { exportFlow, importFlow, replaceFlow, unpackFlow } from '../shared/flowfile.ts'
import { findTwin, keepEdits, relink, replacedBySpec } from '../shared/library.ts'
import { parseOpenApi } from '../shared/openapi.ts'
import { syncFlow } from '../shared/sync.ts'
import type { Collection, Flow, FlowInfo, ImportedCollection, RequestData } from '../shared/types.ts'
import { startDoc } from '../shared/util.ts'

const spec = parseOpenApi(JSON.stringify(demoSpec('http://h', false)))
const file = importFlow(exportFlow(demoFlow('elsewhere', spec, 'http://h')))
const asCollection = (id: string, c: ImportedCollection, sourceUrl: string | null = null): Collection => ({ ...c, id, sourceUrl, updatedAt: '' })
const info = (id: string, name: string): FlowInfo => ({ id: `f-${id}`, collectionId: id, name, folder: '', lastRun: null })
const requests = (f: Flow) => f.doc.nodes.flatMap((n) => (n.data.kind === 'request' ? [n.data] : []))
const sent = (f: Flow) => requests(f).map((d: RequestData) => d.request)

test('a flow file goes into the collection of its spec', () => {
  const c = asCollection('c', spec, 'http://h/spec')
  const twin = findTwin(sent(file), { name: 'Another name' }, [c], [info('c', 'Demo')])
  expect(twin).toMatchObject({ sameName: false, collection: { id: 'c' } })
  const old: Flow = { id: 'f', name: 'Mine', doc: { ...startDoc(), variables: [{ id: '1', key: 'baseUrl', value: 'http://mine', secret: false }, { id: '2', key: 'adminPassword', value: 'kept', secret: true }] } }
  const { flow, ops } = replaceFlow(old, c, file)
  expect(ops).toEqual(c.ops)
  expect(flow).toMatchObject({ id: 'f', name: 'Mine' })
  const keys = new Set(c.ops.map((o) => o.opKey))
  expect(requests(flow).length).toBe(requests(file).length)
  expect(requests(flow).every((d) => d.ref?.collectionId === 'c' && keys.has(d.ref.opKey))).toBe(true)
  expect(sent(flow)).toEqual(sent(file))
  expect(flow.doc.variables.filter((v) => ['baseUrl', 'adminPassword'].includes(v.key)).map((v) => v.value)).toEqual(['http://mine', 'kept'])
})

test('a spec takes over the requests that came from a flow file, and its blocks stay as they are', () => {
  const { flow, content } = unpackFlow(file, 'c')
  expect(findTwin(spec.ops.map((o) => o.request), {}, [asCollection('c', content)], [info('c', 'X')])?.collection.id).toBe('c')
  const replaced = replacedBySpec(content, spec)
  const next = keepEdits(content, spec)
  expect(next.ops).toEqual(spec.ops)
  const linked = relink(flow, 'c', replaced)
  expect(sent(linked)).toEqual(sent(flow))
  expect(syncFlow(linked, 'c', next)).toBeUndefined()
  // Copies the user made in a collection from a spec are not touched.
  expect(replacedBySpec({ ...spec, ops: [...spec.ops, { ...spec.ops[0], opKey: 'own-1', own: true }] }, spec).size).toBe(0)
})

test('an API that only shares a few endpoints is not taken for the same one', () => {
  const c = asCollection('c', { ...spec, ops: spec.ops.slice(0, 2) }, 'http://h/spec')
  const list = spec.ops.map((o) => o.request)
  expect(findTwin(list, { url: 'http://other/spec' }, [c], [info('c', 'Demo')])).toBeUndefined()
  expect(findTwin(list, { url: 'http://h/spec' }, [c], [info('c', 'Demo')])?.sameUrl).toBe(true)
  // Of two with the same name, the one with a spec is better.
  const twice = [asCollection('a', unpackFlow(file, 'a').content), asCollection('b', spec, 'u')]
  expect(findTwin(sent(file), { name: 'demo' }, twice, [info('a', 'Demo'), info('b', 'Demo')])?.collection.id).toBe('b')
})

test('a second collection with the same name gets a number', () => {
  const s = openStore(':memory:')
  for (const _ of [1, 2, 3]) s.create({ id: String(_), name: s.freeName('Shop'), doc: startDoc() })
  expect(s.flowList().map((f) => f.name)).toEqual(['Shop', 'Shop 2', 'Shop 3'])
  s.close()
})
