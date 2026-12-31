import type { FlowDoc, NodeData, Variable } from './types.ts'
import { getPath } from './util.ts'

export type Vars = Record<string, unknown>
const TOKEN = /\{\{\s*([^{}]+?)\s*\}\}/g
/** `$randomUUID` also works, for Postman imports. */
export const BUILT_IN = ['$guid', '$randomUUID', '$timestamp', '$isoTimestamp', '$randomInt']

function lookup(name: string, vars: Vars, depth: number): unknown {
  if (name === '$guid' || name === '$randomUUID') return crypto.randomUUID()
  if (name === '$timestamp') return Math.floor(Date.now() / 1000)
  if (name === '$isoTimestamp') return new Date().toISOString()
  if (name === '$randomInt') return Math.floor(Math.random() * 1000)
  let value: unknown
  if (Object.hasOwn(vars, name)) value = vars[name]
  else {
    const [root, rest] = splitName(name)
    if (Object.hasOwn(vars, root)) value = getPath(vars[root], rest)
  }
  if (value === undefined) throw new Error(`Variable "${name}" has no value. Set it in Variables or save it from an earlier response.`)
  if (typeof value === 'string' && value.includes('{{')) {
    if (depth > 5) throw new Error(`Variable "${name}" refers to itself.`)
    return evaluate(value, vars, depth + 1)
  }
  return value
}

export function splitName(name: string): [string, string] {
  const i = name.search(/[.[]/)
  return i < 0 ? [name, ''] : [name.slice(0, i), name.slice(i)]
}

const str = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v))

/** Like `render`, but a template that is only one variable keeps its original type. */
export function evaluate(text: string, vars: Vars, depth = 0): unknown {
  const only = text.trim().match(/^\{\{\s*([^{}]+?)\s*\}\}$/)
  if (only) return lookup(only[1], vars, depth)
  return text.replace(TOKEN, (_, name) => str(lookup(name, vars, depth)))
}

export const render = (text: string, vars: Vars): string => str(evaluate(text, vars))

/** Fills a JSON template, escaping values placed inside string literals. */
export function renderJson(text: string, vars: Vars): string {
  let out = ''
  let last = 0
  let inString = false
  for (const m of text.matchAll(TOKEN)) {
    const chunk = text.slice(last, m.index)
    for (let i = 0; i < chunk.length; i++) {
      if (inString && chunk[i] === '\\') i++
      else if (chunk[i] === '"') inString = !inString
    }
    const value = lookup(m[1], vars, 0)
    out += chunk + (inString ? JSON.stringify(str(value)).slice(1, -1) : JSON.stringify(value))
    last = m.index + m[0].length
  }
  return out + text.slice(last)
}

/** Every variable a block uses, as written, such as `user.id` or `$guid`. */
export function usedNames(data: NodeData): string[] {
  const texts: string[] = []
  if (data.kind === 'request') {
    const r = data.request
    texts.push(r.url)
    for (const f of [...r.query, ...r.headers]) if (f.enabled) texts.push(f.key, f.value)
    if (r.body.mode === 'json' || r.body.mode === 'text') texts.push(r.body.text)
    if (r.body.mode === 'form' || r.body.mode === 'urlencoded') for (const f of r.body.fields) if (f.enabled) texts.push(f.key, f.value)
    for (const c of data.checks) texts.push(c.value)
  } else if (data.kind === 'condition') texts.push(data.left, data.right)
  else if (data.kind === 'loop') texts.push(data.source)
  else if (data.kind === 'delay') texts.push(data.ms)
  else if (data.kind === 'flow') for (const i of data.inputs) texts.push(i.value)
  return texts.flatMap((t) => [...t.matchAll(TOKEN)].map((m) => m[1]))
}

/** Names of the variables that a block sets. */
export const savedNames = (data: NodeData): string[] => (data.kind === 'request' || data.kind === 'flow' ? data.saves.map((s) => s.variable).filter(Boolean) : [])

/** Root variable names used by a block, in order of appearance. */
export const usedVariables = (data: NodeData): string[] =>
  [...new Set(usedNames(data).map((n) => splitName(n)[0]))].filter((n) => !n.startsWith('$'))

/** Every variable that the blocks of a flow, or the values of its variables, use. */
export const namesIn = (d: Pick<FlowDoc, 'nodes' | 'variables'>): string[] => [
  ...d.nodes.flatMap((n) => usedVariables(n.data)),
  ...d.variables.flatMap((v) => [v.value, ...Object.values(v.values ?? {})]).flatMap((ms) => usedVariables({ kind: 'delay', name: '', ms })),
]

/**
 * The variables a flow runs with. Its own come first, and global ones fill in what it does not have or left empty.
 * A value stays secret when either side marks it so.
 */
export function withGlobals(own: Variable[], globals: Variable[]): Variable[] {
  const shared = new Map(globals.filter((g) => g.key).map((g) => [g.key, g]))
  const merged = own.map((v) => {
    const g = shared.get(v.key)
    if (!g || v.value !== '') return v
    const values = { ...g.values, ...v.values }
    return { ...v, value: g.value, secret: v.secret || g.secret, ...(Object.keys(values).length && { values }) }
  })
  const names = new Set(own.map((v) => v.key))
  return [...merged, ...[...shared.values()].filter((g) => !names.has(g.key))]
}

/** Every variable name that something in the flow provides. */
export function providedVariables(doc: Pick<FlowDoc, 'nodes' | 'variables'>): Set<string> {
  const names = new Set(doc.variables.filter((v) => v.value !== '').map((v) => v.key))
  for (const n of doc.nodes) {
    for (const name of savedNames(n.data)) names.add(name)
    if (n.data.kind === 'loop') names.add(n.data.item || 'item').add('index')
  }
  return names
}

/** `value` is what the flow starts with; `from` is the block that sets it during a run. */
export type Suggestion = { name: string; value?: string; from?: string; builtIn?: boolean }
export type OpenVariable = { start: number; end: number; query: string; single: boolean }

/** The variable being typed at the caret: "{", "{{" or "{{na". `end` includes the rest of a variable that is already closed. */
export function openVariable(text: string, caret: number): OpenVariable | null {
  const m = text.slice(0, caret).match(/(\{\{?) *([^{}\s"',:]*)$/)
  if (!m) return null
  const rest = text.slice(caret).match(/^[^{}\s"',:]* *\}\}/)?.[0].length ?? 0
  return { start: caret - m[0].length, end: caret + rest, query: m[2], single: m[1] === '{' }
}

/** Every variable the flow knows, also ones that are only used so far. Names starting with the query come first. */
export function suggestVariables(doc: Pick<FlowDoc, 'nodes' | 'variables'>, query: string, editing?: string): Suggestion[] {
  const all = new Map<string, Suggestion>()
  const add = (s: Suggestion) => { if (s.name && !(all.get(s.name)?.value || all.get(s.name)?.from)) all.set(s.name, s) }
  for (const v of doc.variables) add({ name: v.key, value: v.secret && v.value ? '••••••' : v.value })
  for (const n of doc.nodes) {
    if (n.data.kind !== 'start') for (const name of savedNames(n.data)) add({ name, from: n.data.name })
    if (n.data.kind === 'loop') for (const name of [n.data.item || 'item', 'index']) add({ name, from: n.data.name })
  }
  for (const name of doc.nodes.flatMap((n) => usedVariables(n.data))) if (!all.has(name) && name !== editing) add({ name })
  for (const name of ['$guid', '$timestamp', '$isoTimestamp', '$randomInt']) add({ name, builtIn: true })
  const q = query.toLowerCase()
  const found = [...all.values()].filter((s) => s.name.toLowerCase().includes(q))
  const first = (s: Suggestion) => s.name.toLowerCase().startsWith(q)
  return [...found.filter(first), ...found.filter((s) => !first(s))]
}
