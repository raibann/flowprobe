import type { ImportedCollection, ImportedOp } from './types.ts'
import { folderPath, uid } from './util.ts'

/** One change to the requests of a collection. `keys` are request keys. Folders are given by path. */
export type LibraryEdit =
  | { do: 'rename'; key: string; name: string }
  | { do: 'move'; key: string; folder: string }
  | { do: 'duplicate'; key: string }
  | { do: 'delete'; key: string }
  | { do: 'moveFolder'; from: string; to: string }
  | { do: 'duplicateFolder'; from: string }
  | { do: 'deleteFolder'; from: string }
  | { do: 'restore' }

export const inFolder = (folder: string, path: string) => folder === path || folder.startsWith(`${path} / `)

const moved = (o: ImportedOp, folder: string): ImportedOp => ({ ...o, folder: folderPath(folder), moved: true })
const copy = (o: ImportedOp, change: Partial<ImportedOp>): ImportedOp => ({ ...structuredClone(o), ...change, opKey: `own-${uid()}`, own: true })

export function editLibrary<C extends ImportedCollection>(c: C, e: LibraryEdit): C {
  const remove = (gone: (o: ImportedOp) => boolean): C => ({ ...c, ops: c.ops.filter((o) => !gone(o)), deleted: [...(c.deleted ?? []), ...c.ops.filter(gone)] })
  const change = (key: string, fn: (o: ImportedOp) => ImportedOp[]): C => ({ ...c, ops: c.ops.flatMap((o) => (o.opKey === key ? fn(o) : [o])) })
  switch (e.do) {
    case 'rename': return change(e.key, (o) => [{ ...o, name: e.name.trim() || o.name, renamed: true }])
    case 'move': return change(e.key, (o) => [moved(o, e.folder)])
    case 'duplicate': return change(e.key, (o) => [o, copy(o, { name: `${o.name} copy` })])
    case 'delete': return remove((o) => o.opKey === e.key)
    case 'moveFolder': return { ...c, ops: c.ops.map((o) => (inFolder(o.folder, e.from) ? moved(o, `${e.to} / ${o.folder.slice(e.from.length)}`) : o)) }
    case 'duplicateFolder': {
      let to = `${e.from} copy`
      for (let i = 2; c.ops.some((o) => inFolder(o.folder, to)); i++) to = `${e.from} copy ${i}`
      return { ...c, ops: [...c.ops, ...c.ops.filter((o) => inFolder(o.folder, e.from)).map((o) => copy(o, { folder: to + o.folder.slice(e.from.length) }))] }
    }
    case 'deleteFolder': return remove((o) => inFolder(o.folder, e.from))
    case 'restore': return { ...c, ops: [...c.ops, ...(c.deleted ?? [])], deleted: [] }
    default: throw new Error('That change is not supported.')
  }
}

/** Carries renamed, moved, copied and deleted requests over to a newly imported version. */
export function keepEdits(old: ImportedCollection | undefined, next: ImportedCollection): ImportedCollection {
  if (!old) return next
  const before = new Map([...old.ops, ...(old.deleted ?? [])].map((o) => [o.opKey, o]))
  const deleted = new Set(old.deleted?.map((o) => o.opKey))
  const all = [
    ...next.ops.map((o) => {
      const prev = before.get(o.opKey)
      return { ...o, ...(prev?.renamed && { name: prev.name, renamed: true }), ...(prev?.moved && { folder: prev.folder, moved: true }) }
    }),
    ...[...before.values()].filter((o) => o.own),
  ]
  return { ...next, ops: all.filter((o) => !deleted.has(o.opKey)), deleted: all.filter((o) => deleted.has(o.opKey)) }
}
