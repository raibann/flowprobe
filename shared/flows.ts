import { runVariables } from './environments.ts'
import { namesIn, savedNames, usedVariables } from './template.ts'
import type { Flow, FlowDoc, FlowInput, FlowSave, IncludedFlow, Variable } from './types.ts'

/* A flow block runs another flow. It links to it by id, so renaming that flow is safe. For a run or a flow file, `flows`
   of the doc holds every flow that can be reached, also through other flows. */

/** Ids of the flows that the blocks of a flow run. */
export const calledBy = (doc: Pick<FlowDoc, 'nodes'>): string[] =>
  [...new Set(doc.nodes.flatMap((n) => (n.data.kind === 'flow' && n.data.flowId ? [n.data.flowId] : [])))]

/** Ids of every flow that can be reached from these. Also ends for flows that run each other. */
export function reachable(from: string[], calls: (id: string) => string[]): Set<string> {
  const seen = new Set(from)
  for (const id of seen) for (const next of calls(id)) seen.add(next)
  return seen
}

/** Adds the flows that a flow runs. Ones that do not exist are left out. `prepare` runs once for each of them. */
export function withFlows(doc: FlowDoc, find: (id: string) => { name: string; doc: FlowDoc } | undefined, prepare: (doc: FlowDoc) => FlowDoc = (x) => x): FlowDoc {
  const flows: Record<string, IncludedFlow> = {}
  reachable(calledBy(doc), (id) => {
    const hit = find(id)
    if (!hit) return []
    const { flows: _, ...inner } = hit.doc
    flows[id] = { name: hit.name, doc: prepare(inner) }
    return calledBy(inner)
  })
  const { flows: _, ...own } = doc
  return Object.keys(flows).length ? { ...own, flows } : own
}

/** The flow that a block runs, from those that were added to the doc. */
export const includedFlow = (doc: FlowDoc, id: string): IncludedFlow | undefined => (doc.flows && Object.hasOwn(doc.flows, id) ? doc.flows[id] : undefined)

/** What is wrong when flows run each other in a circle, which would never end. */
export function circleProblem(doc: FlowDoc): string | undefined {
  const done = new Set<string>()
  const visit = (id: string, trail: string[]): string[] | undefined => {
    if (trail.includes(id)) return [...trail.slice(trail.indexOf(id)), id]
    if (done.has(id)) return undefined
    const flow = includedFlow(doc, id)
    for (const next of flow ? calledBy(flow.doc) : []) {
      const hit = visit(next, [...trail, id])
      if (hit) return hit
    }
    done.add(id)
    return undefined
  }
  for (const id of calledBy(doc)) {
    const circle = visit(id, [])
    if (!circle) continue
    const names = circle.map((x) => `"${includedFlow(doc, x)!.name}"`)
    return names.length === 2 ? `The flow ${names[0]} runs itself. Remove the block that does this.` : `These flows run each other in a circle: ${names.join(' → ')}. Remove one of the blocks that does this.`
  }
  return undefined
}

/** The doc itself and those of the flows it runs. */
export const allDocs = (doc: FlowDoc): FlowDoc[] => [doc, ...Object.values(doc.flows ?? {}).map((f) => f.doc)]
/** Also the variables of the flows it runs, whose secrets can appear in the same results. */
export const allVariables = (doc: FlowDoc): Variable[] => allDocs(doc).flatMap((d) => d.variables)

/** What the block settings show about a flow that can be run: what can be set, and what can be kept. */
export type FlowPorts = { id: string; name: string; /** Leaves out the value of a secret. */ inputs: { name: string; value?: string; secret: boolean; set: boolean }[]; outputs: string[] }
/** `flows` are those that can be chosen without a circle. `usedBy` are the names of flows that run this one. `names` are variables used in the flows it runs. */
export type FlowLinks = { flows: FlowPorts[]; usedBy: string[]; names: string[] }

export function flowLinks(id: string, all: Flow[], globals: Variable[], environment: string): FlowLinks {
  const byId = new Map(all.map((f) => [f.id, f]))
  const calls = (x: string) => { const f = byId.get(x); return f ? calledBy(f.doc) : [] }
  const ports = ({ id, name, doc }: Flow): FlowPorts => {
    const values = new Map(runVariables(doc.variables, globals, environment).map((v) => [v.key, v]))
    const outputs = [...new Set(doc.nodes.flatMap((n) => savedNames(n.data)))]
    const inside = new Set([...outputs, ...doc.nodes.flatMap((n) => (n.data.kind === 'loop' ? [n.data.item || 'item', 'index'] : []))])
    const own = doc.variables.map((v) => v.key).filter(Boolean)
    const names = new Set([...own, ...doc.nodes.flatMap((n) => usedVariables(n.data)).filter((x) => !inside.has(x))])
    return { id, name, outputs, inputs: [...names].map((x) => {
      const { value = '', secret = false } = values.get(x) ?? {}
      return { name: x, secret, set: value !== '', ...(!secret && value && { value }) }
    }) }
  }
  return {
    flows: all.filter((f) => !reachable([f.id], calls).has(id)).map(ports),
    usedBy: all.filter((f) => f.id !== id && calls(f.id).includes(id)).map((f) => f.name),
    names: [...reachable(calls(id), calls)].flatMap((x) => { const f = byId.get(x); return f ? namesIn(f.doc) : [] }),
  }
}

/** Keeps the values that were changed for the block. An empty one goes back to what the flow has itself. */
export const setInput = (list: FlowInput[], variable: string, value: string, id: string): FlowInput[] =>
  value === '' ? list.filter((x) => x.variable !== variable) : list.some((x) => x.variable === variable) ? list.map((x) => (x.variable === variable ? { ...x, value } : x)) : [...list, { id, variable, value }]
/** Every value of the flow, under its own name. */
export const keepAll = (outputs: string[], id: () => string): FlowSave[] => outputs.map((name) => ({ id: id(), variable: name, from: name }))
