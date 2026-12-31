import { joinSchemas, responseChanges, usedSchemas } from './contract.ts'
import { runVariables } from './environments.ts'
import { callsEndpoint, endpoint } from './flowfile.ts'
import { includedFlow, withFlows } from './flows.ts'
import type { Collection, Flow, FlowDoc, FlowNode, IncludedFlow, ImportedCollection, ImportedOp, KV, OpChange, RequestData, RequestSpec, Responses, Schemas, SyncPreview, Variable } from './types.ts'

const parseObject = (text: string): Record<string, unknown> | undefined => {
  try {
    const v = JSON.parse(text)
    return v && typeof v === 'object' && !Array.isArray(v) ? v : undefined
  } catch {
    return undefined
  }
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const bodyKeys = (r: RequestSpec) => (r.body.mode === 'json' ? Object.keys(parseObject(r.body.text) ?? {}) : r.body.fields.map((f) => f.key))
const plain = (list: KV[]) => list.map(({ key, value, enabled }) => ({ key, value, enabled }))

/** Plain-language differences between two imported versions of an endpoint. */
export function describe(a: RequestSpec, b: RequestSpec): string[] {
  const out: string[] = []
  if (a.method !== b.method) out.push(`Method ${a.method} → ${b.method}`)
  if (a.url !== b.url) out.push(`Path ${a.url.replace('{{baseUrl}}', '')} → ${b.url.replace('{{baseUrl}}', '')}`)
  const diff = (label: string, x: string[], y: string[]) => {
    for (const k of y) if (!x.includes(k)) out.push(`${label} "${k}" added`)
    for (const k of x) if (!y.includes(k)) out.push(`${label} "${k}" removed`)
  }
  diff('Query parameter', a.query.map((q) => q.key), b.query.map((q) => q.key))
  diff('Header', a.headers.map((q) => q.key), b.headers.map((q) => q.key))
  if (a.body.mode !== b.body.mode) out.push(`Body type ${a.body.mode} → ${b.body.mode}`)
  else {
    const before = out.length
    diff('Body field', bodyKeys(a), bodyKeys(b))
    if (out.length === before && (a.body.text !== b.body.text || !same(plain(a.body.fields), plain(b.body.fields)))) out.push('Body example changed')
  }
  if (!out.length && !same([plain(a.query), plain(a.headers)], [plain(b.query), plain(b.headers)])) out.push('Parameter defaults changed')
  return out
}

/** Applies spec changes to an edited list: new keys arrive, dropped keys go, everything else stays as edited. */
function mergeList<T extends KV>(mine: T[], base: T[], next: T[]): T[] {
  const has = (list: T[], key: string) => list.some((x) => x.key.toLowerCase() === key.toLowerCase())
  return [
    ...mine.filter((m) => has(next, m.key) || !has(base, m.key)),
    ...next.filter((n) => !has(base, n.key) && !has(mine, n.key)),
  ]
}

export function mergeRequest(mine: RequestSpec, base: RequestSpec, next: RequestSpec, address?: string): RequestSpec {
  const body = { ...mine.body }
  if (base.body.mode !== next.body.mode) Object.assign(body, next.body)
  else if (body.mode === next.body.mode) {
    body.fields = mergeList(mine.body.fields, base.body.fields, next.body.fields)
    if (mine.body.text === base.body.text) body.text = next.body.text
    else if (body.mode === 'json') {
      const [m, b, n] = [mine, base, next].map((r) => parseObject(r.body.text))
      // An edited body with unquoted {{variables}} is not parseable, so it is left alone.
      if (m && b && n) {
        const merged = { ...m }
        for (const k of Object.keys(b)) if (!(k in n)) delete merged[k]
        for (const k of Object.keys(n)) if (!(k in b) && !(k in m)) merged[k] = n[k]
        if (!same(merged, m)) body.text = JSON.stringify(merged, null, 2)
      }
    }
  }
  return {
    method: base.method === next.method ? mine.method : next.method,
    url: base.url === next.url ? mine.url : withAddress(next, address).url,
    query: mergeList(mine.query, base.query, next.query),
    headers: mergeList(mine.headers, base.headers, next.headers),
    body,
  }
}

export function previewSync(old: Collection | undefined, next: ImportedCollection, flows: Flow[]): SyncPreview {
  const usedIn = (opKey: string) =>
    old ? flows.filter((f) => f.doc.nodes.some((n) => n.data.kind === 'request' && n.data.ref?.collectionId === old.id && n.data.ref.opKey === opKey)).map((f) => f.name) : []
  const row = (op: { opKey: string; name: string; request: RequestSpec }, changes: string[] = []): OpChange => ({ opKey: op.opKey, name: op.name, method: op.request.method, changes, usedIn: usedIn(op.opKey) })
  const before = new Map(old?.ops.map((o) => [o.opKey, o]))
  const after = new Set(next.ops.map((o) => o.opKey))
  const preview: SyncPreview = { name: next.name, added: [], changed: [], removed: [], unchanged: 0, warnings: next.warnings }
  for (const op of next.ops) {
    const prev = before.get(op.opKey)
    if (!prev) { preview.added.push(row(op)); continue }
    const changes = describe(prev.request, op.request)
    changes.push(...responseChanges(prev.responses, old?.schemas, op.responses, next.schemas))
    if (prev.name !== op.name) changes.push(`Renamed from "${prev.name}"`)
    if (changes.length) preview.changed.push(row(op, changes))
    else preview.unchanged++
  }
  for (const op of old?.ops ?? []) if (!after.has(op.opKey)) preview.removed.push(row(op))
  return preview
}

const ADDRESS = /^\{\{([^{}]+)\}\}/
const addressOf = (c: ImportedCollection | undefined, key: string) => c?.variables.find((v) => v.key === key)?.value
const withAddress = (r: RequestSpec, name?: string): RequestSpec => (name ? { ...r, url: r.url.replace(ADDRESS, `{{${name}}}`) } : r)

/**
 * Prepares a request for a flow, with the variables it still needs there. A request from another
 * collection gets its own address variable, unless both APIs run at the same address.
 */
export function placeOp(c: Collection, op: ImportedOp, home: Collection | undefined, doc: Pick<FlowDoc, 'nodes' | 'variables'>) {
  const values = new Map(doc.variables.map((v) => [v.key, v.value]))
  const key = op.request.url.match(ADDRESS)?.[1] ?? ''
  const value = addressOf(c, key)
  let address: string | undefined
  if (value && c.id !== home?.id && value !== addressOf(home, key)) {
    const used = doc.nodes.flatMap(({ data }) => (data.kind === 'request' && data.ref?.collectionId === c.id && data.ref.address ? [data.ref.address] : []))[0]
    const stem = `${c.name.replace(/[^\p{L}\p{M}\p{N}]+/gu, '_').replace(/^_|_$/g, '') || 'shared'}_${key}`
    address = used ?? stem
    for (let i = 2; !used && values.has(address) && values.get(address) !== value; i++) address = `${stem}_${i}`
  }
  const request = withAddress(structuredClone(op.request), address)
  const text = JSON.stringify(request)
  const variables = [...c.variables, ...(address ? [{ key: address, value: value! }] : [])].filter((v) => v.value && !values.has(v.key) && text.includes(`{{${v.key}}}`))
  return { request, ref: { collectionId: c.id, opKey: op.opKey, ...(address && { address }) }, base: op.request, variables }
}

/**
 * The blocks of a flow that send this request. Blocks without a link, such as those from an older flow file,
 * count when they call the same endpoint of the flow's own collection.
 */
export function blocksOf(c: Collection, op: ImportedOp, homeId: string | undefined, nodes: FlowNode[]): FlowNode[] {
  return nodes.filter(({ data }) => data.kind === 'request' && (data.ref
    ? data.ref.collectionId === c.id && data.ref.opKey === op.opKey
    : c.id === homeId && endpoint(data.request) === endpoint(op.request)))
}

/** The imported request behind a block, unless the block was edited to call something else. */
export function linkedOp(data: RequestData, collections: Collection[]): ImportedOp | undefined {
  const c = data.ref && collections.find((x) => x.id === data.ref!.collectionId)
  const op = c && [...c.ops, ...(c.deleted ?? [])].find((o) => o.opKey === data.ref!.opKey)
  return op && callsEndpoint(data.request, op.request) ? op : undefined
}

/** Adds what the specs say about the responses, so a run can check them and a flow file works on its own. Collections with these checks turned off are left out. */
export function withContracts(doc: FlowDoc, collections: Collection[]): FlowDoc {
  const found = new Map<string, Responses>()
  let schemas: Schemas = {}
  for (const c of collections) {
    if (c.skipSpec) continue
    const mine = doc.nodes.flatMap(({ id, data }) => {
      const responses = data.kind === 'request' && data.ref?.collectionId === c.id ? linkedOp(data, [c])?.responses : undefined
      return responses ? [{ id, responses }] : []
    })
    if (!mine.length) continue
    const joined = joinSchemas(schemas, usedSchemas(mine.map((x) => x.responses), c.schemas))
    schemas = joined.schemas
    for (const x of mine) found.set(x.id, joined.move(x.responses))
  }
  if (!found.size) return doc
  const nodes = doc.nodes.map((n) => (n.data.kind === 'request' && found.has(n.id) ? { ...n, data: { ...n.data, responses: found.get(n.id) } } : n))
  return { ...doc, nodes, schemas }
}

type RunSetup = { find?: (id: string) => IncludedFlow | undefined; collections?: Collection[]; globals?: Variable[]; environment?: string }
/**
 * Everything a run needs: the flows that the blocks run, what the specs say, and the values of the variables for one
 * environment. Without `find`, the other flows come from the doc itself, as in a flow file.
 */
export function prepareRun(doc: FlowDoc, { find = (id) => includedFlow(doc, id), collections = [], globals = [], environment = '' }: RunSetup): FlowDoc {
  const prepare = (d: FlowDoc): FlowDoc => ({ ...withContracts(d, collections), variables: runVariables(d.variables, globals, environment) })
  return withFlows(prepare(doc), find, prepare)
}

/** Updates every block linked to the collection. Returns undefined when the flow is unaffected. */
export function syncFlow(flow: Flow, collectionId: string, next: ImportedCollection): Flow | undefined {
  const ops = new Map(next.ops.map((o) => [o.opKey, o]))
  let touched = false
  const nodes = flow.doc.nodes.map((n) => {
    if (n.data.kind !== 'request' || n.data.ref?.collectionId !== collectionId) return n
    const d: RequestData = n.data
    const op = ops.get(d.ref!.opKey)
    if (!op) {
      if (d.missing) return n
      touched = true
      return { ...n, data: { ...d, missing: true } }
    }
    const base = d.base ?? d.request
    if (!d.missing && !describe(base, op.request).length) return n
    touched = true
    return { ...n, data: { ...d, missing: false, request: mergeRequest(d.request, base, op.request, d.ref!.address), base: op.request } }
  })
  return touched ? { ...flow, doc: { ...flow.doc, nodes } } : undefined
}
