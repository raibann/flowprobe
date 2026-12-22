import type { FlowDoc, NodeData } from './types.ts'
import { getPath } from './util.ts'

export type Vars = Record<string, unknown>
const TOKEN = /\{\{\s*([^{}]+?)\s*\}\}/g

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

function splitName(name: string): [string, string] {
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

/** Root variable names used by a block, in order of appearance. */
export function usedVariables(data: NodeData): string[] {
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
  const names = texts.flatMap((t) => [...t.matchAll(TOKEN)].map((m) => splitName(m[1])[0]))
  return [...new Set(names)].filter((n) => !n.startsWith('$'))
}

/** Every variable name that something in the flow provides. */
export function providedVariables(doc: Pick<FlowDoc, 'nodes' | 'variables'>): Set<string> {
  const names = new Set(doc.variables.filter((v) => v.value !== '').map((v) => v.key))
  for (const n of doc.nodes) {
    if (n.data.kind === 'request') for (const s of n.data.saves) names.add(s.variable)
    if (n.data.kind === 'loop') names.add(n.data.item || 'item').add('index')
  }
  return names
}
