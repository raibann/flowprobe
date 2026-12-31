import { joinSchemas, usedSchemas } from './contract.ts'
import { mapKeys } from './environments.ts'
import { calledBy, circleProblem, includedFlow, reachable } from './flows.ts'
import { usedVariables, withGlobals } from './template.ts'
import type { Collection, Environment, Flow, FlowDoc, ImportedCollection, ImportedOp, RequestSpec, Schemas, Variable } from './types.ts'
import { folderPath, uid } from './util.ts'

/** The variables of a flow, with the global ones it uses, so the file also works on another computer. */
function portable(doc: FlowDoc, globals: Variable[]): Variable[] {
  const all = withGlobals(doc.variables, globals)
  const needed = new Set([...doc.variables.map((v) => v.key), ...doc.nodes.flatMap((n) => usedVariables(n.data))])
  // A value can use other variables. Names added here are visited too.
  for (const name of needed) for (const v of all) if (v.key === name) for (const ms of [v.value, ...Object.values(v.values ?? {})]) for (const x of usedVariables({ kind: 'delay', name: '', ms })) needed.add(x)
  return all.filter((v) => needed.has(v.key))
}

/** Portable JSON for sharing and CI. Secret values are left out, also those of the flows it runs, which `withFlows` adds first. `collections` adds the folder of each request, and `environments` the names for their values. */
export function exportFlow(f: Flow, collections: Collection[] = [], globals: Variable[] = [], environments: Environment[] = []): string {
  const circle = circleProblem(f.doc)
  if (circle) throw new Error(circle)
  const pack = (doc: FlowDoc): FlowDoc => {
    const nodes = doc.nodes.map((n) => {
      if (n.data.kind !== 'request' || !n.data.ref) return n
      const { collectionId, opKey } = n.data.ref
      const folder = collections.find((c) => c.id === collectionId)?.ops.find((o) => o.opKey === opKey)?.folder
      return folder ? { ...n, data: { ...n.data, folder } } : n
    })
    const named = mapKeys(portable(doc, globals), (id) => environments.find((e) => e.id === id)?.name)
    const variables = named.map(({ values, ...v }) => (v.secret ? { ...v, value: '' } : { ...v, ...(values && { values }) }))
    return { ...doc, nodes, variables }
  }
  const { flows, ...own } = f.doc
  const included = flows && Object.fromEntries(Object.entries(flows).map(([id, x]) => [id, { name: x.name, doc: pack(x.doc) }]))
  return JSON.stringify({ flowprobe: 1, name: f.name, doc: { ...pack(own), ...(included && { flows: included }) } }, null, 2)
}

export function importFlow(text: string): Flow {
  let data: { flowprobe?: number; name?: string; doc?: FlowDoc }
  try {
    data = JSON.parse(text)
  } catch (e) {
    throw new Error(`The flow file is not valid JSON: ${(e as Error).message}`)
  }
  const d = data?.doc
  const isDoc = (x?: FlowDoc): x is FlowDoc => Array.isArray(x?.nodes) && Array.isArray(x.edges) && Array.isArray(x.variables)
  if (data?.flowprobe !== 1 || !isDoc(d)) throw new Error('This is not a Flowprobe flow file.')
  if (d.flows !== undefined && (typeof d.flows !== 'object' || d.flows === null || Array.isArray(d.flows))) throw new Error('"flows" in the flow file must be an object.')
  const flows = Object.fromEntries(Object.entries(d.flows ?? {}).map(([id, x]) => {
    if (!isDoc(x?.doc)) throw new Error(`The flow "${id}" in "flows" needs a "doc" with nodes, edges and variables.`)
    return [id, { name: String(x.name || id), doc: { ...x.doc, parallel: Boolean(x.doc.parallel) } }]
  }))
  return { id: uid(), name: String(data.name || 'Imported flow'), doc: { ...d, parallel: Boolean(d.parallel), ...(d.flows && { flows }) } }
}

/** Ids that the app gives. One that was written by hand, such as "login", can mean another flow in the next file. */
const APP_ID = /^[0-9a-f]{8}$/
/**
 * Takes the flows out of a file that the imported one runs. One that is already here, with the same id, is used as it is.
 * Those in `added` are new. They keep their id where they can, so the next file with the same flow finds them.
 */
export function splitFlows(given: Flow, isHere: (id: string) => boolean): { flow: Flow; added: Flow[]; used: string[] } {
  const { flows: _, ...own } = given.doc
  const ids = new Map<string, string>()
  const included = [...reachable(calledBy(own), (id) => calledBy(includedFlow(given.doc, id)?.doc ?? { nodes: [] }))].filter((id) => includedFlow(given.doc, id))
  for (const id of included) ids.set(id, APP_ID.test(id) ? id : uid())
  const link = (doc: FlowDoc): FlowDoc => ({ ...doc, nodes: doc.nodes.map((n) => (n.data.kind === 'flow' ? { ...n, data: { ...n.data, flowId: ids.get(n.data.flowId) ?? n.data.flowId } } : n)) })
  // A flow that is here brings its own inner flows, so those in the file are not needed for it.
  const wanted = reachable(calledBy(own), (id) => (isHere(ids.get(id) ?? id) ? [] : calledBy(includedFlow(given.doc, id)?.doc ?? { nodes: [] })))
  const [used, added] = [included.filter((id) => wanted.has(id) && isHere(ids.get(id)!)), included.filter((id) => wanted.has(id) && !isHere(ids.get(id)!))]
  return {
    flow: { ...given, doc: link(own) }, used: used.map((id) => ids.get(id)!),
    added: added.map((id) => { const x = includedFlow(given.doc, id)!; return { id: ids.get(id)!, name: x.name, doc: link(x.doc) } }),
  }
}

/** The path without its address and query. */
const pathOf = (url: string) => url.trim().replace(/^(https?:\/\/[^/?#]*|\{\{[^{}]+\}\})/i, '').split(/[?#]/)[0]

/** Method and path. Two requests with the same one call the same endpoint, whatever their parameters are called. */
export const endpoint = (r: RequestSpec) => `${r.method} ${pathOf(r.url).replace(/\{\{[^{}]+\}\}/g, '{}').replace(/\/$/, '')}`

/** Whether an edited request still calls the endpoint. Its parameters may have been filled in, and its address may have been written out. */
export function callsEndpoint(r: RequestSpec, original: RequestSpec): boolean {
  if (r.method !== original.method) return false
  const parts = (url: string) => pathOf(url).split('/').filter(Boolean)
  const [mine, theirs] = [parts(r.url), parts(original.url)]
  // A written out address can include a path that used to be part of the variable.
  const extra = mine.length - theirs.length
  if (extra < 0 || (extra > 0 && !(/^\s*https?:/i.test(r.url) && original.url.trim().startsWith('{{')))) return false
  return theirs.every((x, i) => x.includes('{{') || x === mine[i + extra])
}

/** \"{{baseUrl}}/api/v1/order-items/{{id}}" belongs in "Order items". */
export function folderFromUrl(url: string): string {
  const first = pathOf(url).split('/').find((x) => x && !x.includes('{{') && !/^(api|rest|open-?api|v\d+(\.\d+)*)$/i.test(x)) ?? ''
  const words = first.replace(/[-_]+/g, ' ').trim()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/**
 * Fills a new collection with the requests of an imported flow, and links the blocks to them.
 * Blocks that call the same endpoint share one request. Those in `known` are used where they fit, and are not returned.
 * The flow must have passed the shape checks of `validateFlow`.
 */
export function unpackFlow(flow: Flow, collectionId: string, known: ImportedOp[] = []): { flow: Flow; content: ImportedCollection } {
  const ops = new Map<string, ImportedOp>()
  const existing = new Map(known.toReversed().map((o) => [endpoint(o.request), o]))
  const nodes = flow.doc.nodes.map((n) => {
    if (n.data.kind !== 'request') return n
    // The links in the file belong to the computer it came from.
    const { folder, responses, ref: _, base: __, missing: ___, ...data } = n.data
    const key = endpoint(data.request)
    let op = existing.get(key) ?? ops.get(key)
    if (!op) {
      // Uploaded files stay in the block only, because they can be large.
      const request: RequestSpec = structuredClone({ ...data.request, body: { ...data.request.body, fields: data.request.body.fields.map(({ file: _file, ...f }) => f) } })
      op = { opKey: `own-${uid()}`, name: data.name, folder: folder === undefined ? folderFromUrl(data.request.url) : folderPath(folder), request, own: true, ...(responses && { responses }) }
      ops.set(key, op)
    }
    return { ...n, data: { ...data, ref: { collectionId, opKey: op.opKey }, base: op.request } }
  })
  const variables = flow.doc.variables.map((v) => ({ key: v.key, value: v.secret ? '' : v.value }))
  const { schemas: given, flows: _, ...doc } = flow.doc
  const schemas = usedSchemas([...ops.values()].map((o) => o.responses), given)
  return { flow: { ...flow, doc: { ...doc, nodes } }, content: { name: flow.name, kind: 'openapi', variables, ops: [...ops.values()], ...(Object.keys(schemas).length && { schemas }), warnings: [] } }
}

/**
 * Puts an imported flow in the place of the one a collection has. Its requests stay, and only missing ones are added.
 * Values of variables that are already set stay as well.
 */
export function replaceFlow(old: Flow, c: Collection, next: Flow): { flow: Flow; ops: ImportedOp[]; schemas: Schemas } {
  const { flow, content } = unpackFlow(next, c.id, [...c.ops, ...(c.deleted ?? [])])
  const { schemas, move } = joinSchemas(c.schemas ?? {}, content.schemas ?? {})
  const added = content.ops.map((o) => (o.responses ? { ...o, responses: move(o.responses) } : o))
  const given = new Map(next.doc.variables.map((v) => [v.key, v]))
  const mine = old.doc.variables.map((v) => {
    const from = given.get(v.key)
    return from ? { ...v, value: v.value || from.value, ...(from.values && { values: { ...from.values, ...v.values } }) } : v
  })
  const names = new Set(mine.map((v) => v.key))
  return { flow: { ...old, doc: { ...flow.doc, variables: [...mine, ...next.doc.variables.filter((v) => !names.has(v.key))] } }, ops: [...c.ops, ...added], schemas }
}
