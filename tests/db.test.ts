import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { openStore } from '../server/db.ts'
import type { Flow, ImportedCollection, RunResult } from '../shared/types.ts'
import { emptyRequest, folderPath, requestNode } from '../shared/util.ts'

const flow = (id: string, name: string): Flow => ({ id, name, doc: { nodes: [], edges: [], variables: [], parallel: false } })
const result = (status: RunResult['status'], startedAt: string): RunResult => ({ status, startedAt, durationMs: 1, steps: [], variables: {} })

test('a database from before folders existed is upgraded and keeps its flows', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fp-test-'))
  const path = join(dir, 'old.db')
  const old = new DatabaseSync(path)
  old.exec(`CREATE TABLE flows (id TEXT PRIMARY KEY, name TEXT NOT NULL, doc TEXT NOT NULL, updated_at TEXT NOT NULL) STRICT;
    INSERT INTO flows VALUES ('a', 'Old flow', '{"nodes":[],"edges":[],"variables":[],"parallel":false}', '2026-01-01')`)
  old.close()
  for (let i = 0; i < 2; i++) {
    const s = openStore(path)
    expect(s.flowList()).toEqual([{ id: 'a', collectionId: expect.any(String), name: 'Old flow', folder: '', lastRun: null }])
    s.saveFlow(flow('a', 'Old flow'))
    s.close()
  }
  rmSync(dir, { recursive: true })
})

test('saving a flow keeps its folder, and patching changes only what is given', () => {
  const s = openStore(':memory:')
  s.create(flow('a', 'A'))
  s.patchFlow('a', { folder: 'Orders / Admin' })
  s.saveFlow(flow('a', 'A2'))
  expect(s.flowList()[0]).toMatchObject({ name: 'A2', folder: 'Orders / Admin' })
  s.patchFlow('a', { name: 'A3' })
  s.patchFlow('a', { folder: '' })
  expect(s.flowList()[0]).toMatchObject({ name: 'A3', folder: '' })
})

test('the list shows the latest run, and a copy starts without history', () => {
  const s = openStore(':memory:')
  s.create(flow('a', 'A'))
  s.patchFlow('a', { folder: 'Orders' })
  s.saveRun(flow('a', 'A'), result('failed', '2026-01-02'), 'app')
  s.saveRun(flow('a', 'A'), result('passed', '2026-01-01'), 'cli')
  const copy = s.duplicate('a')!
  expect(s.flowList()).toMatchObject([{ id: 'a', name: 'A', folder: 'Orders', lastRun: 'failed' }, { id: copy.id, name: 'A copy', folder: 'Orders', lastRun: null }])
  expect(s.duplicate('missing')).toBeUndefined()
})

test('folder paths are tidied', () => {
  expect(folderPath(' Orders/ Admin / ')).toBe('Orders / Admin')
  expect(folderPath(' / ')).toBe('')
})

test('a database reports its first start only once', () => {
  const s = openStore(':memory:')
  expect([s.firstStart(), s.firstStart()]).toEqual([true, false])
})

const op = (opKey: string) => ({ opKey, name: opKey, folder: '', request: emptyRequest() })
const content = (name: string, ...keys: string[]): ImportedCollection => ({ name, kind: 'openapi', variables: [], ops: keys.map(op), warnings: [] })
const uses = (id: string, name: string, ...collectionIds: string[]): Flow => ({
  id, name, doc: { nodes: collectionIds.map((collectionId, i) => ({ id: String(i), type: 'request', position: { x: 0, y: 0 }, data: requestNode('r', emptyRequest(), { ref: { collectionId, opKey: 'k' } }) })), edges: [], variables: [], parallel: false },
})
const refs = (f: Flow | undefined) => f!.doc.nodes.map((n) => (n.data.kind === 'request' ? n.data.ref?.collectionId : null))

test('upgrading pairs every flow with one collection and loses neither', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fp-test-'))
  const path = join(dir, 'old.db')
  const old = new DatabaseSync(path)
  old.exec(`CREATE TABLE flows (id TEXT PRIMARY KEY, name TEXT NOT NULL, doc TEXT NOT NULL, updated_at TEXT NOT NULL, folder TEXT NOT NULL DEFAULT '') STRICT;
    CREATE TABLE collections (id TEXT PRIMARY KEY, name TEXT NOT NULL, source_url TEXT, content TEXT NOT NULL, updated_at TEXT NOT NULL) STRICT;`)
  for (const f of [uses('f1', 'A', 'c1', 'c2', 'c2'), uses('f2', 'B', 'c2'), uses('f3', 'C')]) old.prepare("INSERT INTO flows VALUES (?,?,?,'', 'Work')").run(f.id, f.name, JSON.stringify(f.doc))
  for (const id of ['c1', 'c2', 'c3']) old.prepare("INSERT INTO collections VALUES (?,?,NULL,?,'')").run(id, `API ${id}`, JSON.stringify(content('', 'k')))
  old.close()
  const s = openStore(path)
  const list = s.flowList()
  const of = (id: string) => list.find((f) => f.id === id)!.collectionId
  expect(of('f1')).toBe('c2')
  expect(['c1', 'c2', 'c3']).not.toContain(of('f2'))
  expect(s.collection(of('f3'))).toMatchObject({ name: 'C', ops: [] })
  expect(list.filter((f) => ['c1', 'c3'].includes(f.collectionId)).map((f) => f.name)).toEqual(['API c1', 'API c3'])
  expect(new Set(list.map((f) => f.collectionId)).size).toBe(s.collections().length)
  expect(list.find((f) => f.id === 'f1')!.folder).toBe('Work')
  s.close()
  rmSync(dir, { recursive: true })
})

test('deleting a collection deletes its flow and runs, but not blocks shared with other flows', () => {
  const s = openStore(':memory:')
  s.create(uses('a', 'A', 'ca'), content('A', 'k'), null, '', 'ca')
  s.create(uses('b', 'B', 'ca', 'cb'), content('B', 'k'), null, '', 'cb')
  const run = s.saveRun(flow('a', 'A'), result('passed', '2026-01-01'), 'app')
  s.remove('a')
  expect([s.flow('a'), s.collection('ca'), s.run(run)]).toEqual([undefined, undefined, undefined])
  expect(refs(s.flow('b'))).toEqual(['ca', 'cb'])
  s.saveFlow(flow('a', 'A'))
  expect(s.flow('a')).toBeUndefined()
})

test('a copy links to its own collection and keeps links to shared ones', () => {
  const s = openStore(':memory:')
  s.create(uses('a', 'A', 'ca', 'other'), content('A', 'k'), 'http://x/spec', '', 'ca')
  const copy = s.duplicate('a')!
  const { collectionId } = s.flowList().find((f) => f.id === copy.id)!
  expect(refs(s.flow(copy.id))).toEqual([collectionId, 'other'])
  expect(s.collection(collectionId)).toMatchObject({ sourceUrl: 'http://x/spec', ops: [{ opKey: 'k' }] })
})

test('a collection cannot have two flows', () => {
  const s = openStore(':memory:')
  s.create(flow('a', 'A'), undefined, null, '', 'ca')
  expect(() => s.create(flow('b', 'B'), undefined, null, '', 'ca')).toThrow()
  expect(s.flowList()).toHaveLength(1)
})

test('global variables are kept apart from flows', () => {
  const s = openStore(':memory:')
  expect(s.globals()).toEqual([])
  const list = [{ id: 'g', key: 'apiKey', value: 'k', secret: true }]
  s.saveGlobals([])
  s.saveGlobals(list)
  s.create(flow('a', 'A'))
  s.remove('a')
  expect(s.globals()).toEqual(list)
  s.close()
})

test('each block keeps its last response until it is sent again', () => {
  const s = openStore(':memory:')
  const block = (id: string) => ({ id, type: 'request' as const, position: { x: 0, y: 0 }, data: requestNode(id, emptyRequest()) })
  const f = { ...flow('a', 'A'), doc: { ...flow('a', 'A').doc, nodes: [block('x'), block('y')] } }
  s.create(f)
  const step = (nodeId: string, body: string, extra: object = {}) => ({
    id: body, nodeId, name: nodeId, kind: 'request' as const, status: 'success' as const, durationMs: 1,
    request: { method: 'GET', url: 'http://h', headers: [] }, response: { status: 200, statusText: '', headers: [], body, size: 1 }, ...extra,
  })
  const bodies = () => Object.fromEntries(Object.entries(s.responses('a')).map(([k, v]) => [k, v.steps.map((x) => x.response?.body)]))
  s.saveRun(f, { ...result('passed', '2026-01-01'), steps: [step('x', 'x1'), step('x', 'x2'), step('y', 'y1')] }, 'app')
  s.keepResponses(f, { ...result('passed', '2026-01-02'), steps: [step('y', 'y2')] })
  expect(bodies()).toEqual({ x: ['x1', 'x2'], y: ['y2'] })
  expect(s.responses('a').y.at).toBe('2026-01-02')
  // Neither was sent: one had a missing variable, the other was stopped.
  s.keepResponses(f, { ...result('failed', '2026-01-03'), steps: [step('x', '', { request: undefined }), step('y', '', { error: 'Stopped' })] })
  expect(bodies()).toEqual({ x: ['x1', 'x2'], y: ['y2'] })
  s.keepResponses({ ...f, doc: { ...f.doc, nodes: [block('x')] } }, result('passed', '2026-01-04'))
  expect(Object.keys(bodies())).toEqual(['x'])
  s.deleteRuns('a')
  expect(bodies()).toEqual({})
  s.close()
})
