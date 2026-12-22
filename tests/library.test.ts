import { expect, test } from 'vitest'
import { editLibrary, keepEdits } from '../shared/library.ts'
import { previewSync } from '../shared/sync.ts'
import type { ImportedCollection } from '../shared/types.ts'
import { emptyRequest } from '../shared/util.ts'

const spec = (...ops: [string, string][]): ImportedCollection => ({
  name: 'A', kind: 'openapi', variables: [], warnings: [], ops: ops.map(([opKey, folder]) => ({ opKey, name: opKey, folder, request: emptyRequest() })),
})
const list = (c: ImportedCollection) => c.ops.map((o) => `${o.folder}|${o.name}`)
const start = () => spec(['a', 'X'], ['b', 'X / Y'], ['c', 'XY'])

test('folders move, copy and delete with everything inside, and similar names are left alone', () => {
  expect(list(editLibrary(start(), { do: 'moveFolder', from: 'X', to: 'Z' }))).toEqual(['Z|a', 'Z / Y|b', 'XY|c'])
  expect(list(editLibrary(start(), { do: 'moveFolder', from: 'X / Y', to: '' }))).toEqual(['X|a', '|b', 'XY|c'])
  const copied = editLibrary(editLibrary(start(), { do: 'duplicateFolder', from: 'X' }), { do: 'duplicateFolder', from: 'X' })
  expect(list(copied).slice(3)).toEqual(['X copy|a', 'X copy / Y|b', 'X copy 2|a', 'X copy 2 / Y|b'])
  expect(new Set(copied.ops.map((o) => o.opKey)).size).toBe(7)
  expect(list(editLibrary(start(), { do: 'deleteFolder', from: 'X' }))).toEqual(['XY|c'])
})

test('deleted requests can be restored', () => {
  const gone = editLibrary(start(), { do: 'delete', key: 'a' })
  expect(list(gone)).toEqual(['X / Y|b', 'XY|c'])
  expect(list(editLibrary(gone, { do: 'restore' })).sort()).toEqual(list(start()).sort())
})

test('a sync keeps names, folders, copies and deletions', () => {
  let c = editLibrary(start(), { do: 'rename', key: 'a', name: 'Mine' })
  c = editLibrary(c, { do: 'move', key: 'a', folder: 'My/Own' })
  c = editLibrary(c, { do: 'duplicate', key: 'a' })
  c = editLibrary(c, { do: 'delete', key: 'b' })
  const next = keepEdits(c, spec(['a', 'New'], ['b', 'New'], ['c', 'New'], ['d', 'New']))
  expect(list(next)).toEqual(['My / Own|Mine', 'New|c', 'New|d', 'My / Own|Mine copy'])
  expect(next.deleted!.map((o) => o.opKey)).toEqual(['b'])
  const preview = previewSync({ ...c, id: 'x', sourceUrl: null, updatedAt: '' }, next, [])
  expect([preview.added.map((o) => o.opKey), preview.changed, preview.removed]).toEqual([['d'], [], []])
})
