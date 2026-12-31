import { usedSchemas } from './contract.ts'
import { endpoint } from './flowfile.ts'
import type { Collection, Flow, FlowInfo, ImportedCollection, ImportedOp, RequestSpec } from './types.ts'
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
  | { do: 'checkSpec'; on: boolean }

/** Whether the requests came from a spec, and not from a flow file or an empty collection. */
export const hasSource = (c: ImportedCollection) => [...c.ops, ...(c.deleted ?? [])].some((o) => !o.own)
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
    // Undefined is left out when the collection is stored.
    case 'checkSpec': return { ...c, skipSpec: e.on ? undefined : true }
    default: throw new Error('That change is not supported.')
  }
}

export type Twin = { collection: Collection; flow: FlowInfo; sameName: boolean; sameUrl: boolean; shared: number; part: number }
/**
 * Finds the collection that an import most likely belongs to: from the same address, with the same name,
 * or with mostly the same endpoints. `part` is how much of the smaller of the two is in the other.
 */
export function findTwin(requests: RequestSpec[], { name, url }: { name?: string; url?: string }, collections: Collection[], flows: FlowInfo[]): Twin | undefined {
  const wanted = new Set(requests.map(endpoint))
  const plain = (s?: string) => s?.trim().toLowerCase()
  return collections.flatMap((collection): Twin[] => {
    const flow = flows.find((f) => f.collectionId === collection.id)
    if (!flow) return []
    const has = new Set([...collection.ops, ...(collection.deleted ?? [])].map((o) => endpoint(o.request)))
    const shared = [...wanted].filter((x) => has.has(x)).length
    const twin = { collection, flow, shared, part: shared / Math.max(1, Math.min(has.size, wanted.size)), sameName: Boolean(name) && plain(name) === plain(flow.name), sameUrl: Boolean(url) && url === collection.sourceUrl }
    // Unrelated APIs also have a login or a health check in common.
    return twin.sameUrl || twin.sameName || (shared >= 3 && twin.part >= 0.8) ? [twin] : []
  }).sort((a, b) => Number(b.sameUrl) - Number(a.sameUrl) || Number(b.sameName) - Number(a.sameName) || Number(hasSource(b.collection)) - Number(hasSource(a.collection)) || b.shared - a.shared)[0]
}

/**
 * When a spec arrives for a collection made from a flow file, its requests take the place of those from the file.
 * Returns the replaced request keys, each with the request from the spec.
 */
export function replacedBySpec(old: ImportedCollection | undefined, next: ImportedCollection): Map<string, ImportedOp> {
  if (!old || hasSource(old)) return new Map()
  const spec = new Map(next.ops.map((o) => [endpoint(o.request), o]))
  return new Map([...old.ops, ...(old.deleted ?? [])].flatMap((o) => { const hit = spec.get(endpoint(o.request)); return hit ? [[o.opKey, hit]] : [] }))
}
/** Links blocks to the requests that took over. The blocks keep what they send. */
export function relink(flow: Flow, collectionId: string, replaced: Map<string, ImportedOp>): Flow {
  const nodes = flow.doc.nodes.map((n) => {
    if (n.data.kind !== 'request' || n.data.ref?.collectionId !== collectionId) return n
    const op = replaced.get(n.data.ref.opKey)
    return op ? { ...n, data: { ...n.data, ref: { ...n.data.ref, opKey: op.opKey }, base: op.request } } : n
  })
  return { ...flow, doc: { ...flow.doc, nodes } }
}

/** Carries renamed, moved, copied and deleted requests, and the setting for spec checks, over to a newly imported version. */
export function keepEdits(old: ImportedCollection | undefined, next: ImportedCollection): ImportedCollection {
  if (!old) return next
  const replaced = replacedBySpec(old, next)
  const before = new Map([...old.ops, ...(old.deleted ?? [])].map((o) => [o.opKey, o]))
  const deleted = new Set(old.deleted?.map((o) => o.opKey))
  const all = [
    ...next.ops.map((o) => {
      const prev = before.get(o.opKey)
      return { ...o, ...(prev?.renamed && { name: prev.name, renamed: true }), ...(prev?.moved && { folder: prev.folder, moved: true }) }
    }),
    ...[...before.values()].filter((o) => o.own && !replaced.has(o.opKey)),
  ]
  // A copy keeps working when the spec no longer has the schemas it was made with.
  const schemas = usedSchemas(all.map((o) => o.responses), { ...old.schemas, ...next.schemas })
  return { ...next, ...(old.skipSpec && { skipSpec: true }), schemas, ops: all.filter((o) => !deleted.has(o.opKey)), deleted: all.filter((o) => deleted.has(o.opKey)) }
}
