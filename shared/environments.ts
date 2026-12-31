import { withGlobals } from './template.ts'
import type { Environment, Variable } from './types.ts'

/* A variable has a default value, and may have another one for each environment. In the app `values` is keyed by the id
   of the environment, so renaming one is safe. In a flow file it is keyed by name, so the file works on other computers. */

export const envValue = (v: Variable, key: string): string => (key && v.values && Object.hasOwn(v.values, key) ? v.values[key] : '')
export const hasValue = (v: Variable): boolean => v.value !== '' || Object.values(v.values ?? {}).some((x) => x !== '')

/** Every value replaced by the one for this environment, or the default where it has none. */
export const forEnvironment = (list: Variable[], key: string): Variable[] => list.map(({ values, ...v }) => ({ ...v, value: envValue({ ...v, values }, key) || v.value }))

/** The variables a run starts with: those of the collection and the global ones, for one environment. */
export const runVariables = (own: Variable[], globals: Variable[], key: string): Variable[] => forEnvironment(withGlobals(own, globals), key)

/** An empty text removes the value, so the default is used again. */
export function setEnvValue(v: Variable, key: string, value: string): Variable {
  const { values = {}, ...rest } = v
  const { [key]: _, ...others } = values
  const next = value === '' ? others : { ...others, [key]: value }
  return Object.keys(next).length ? { ...rest, values: next } : rest
}

/** Changes the keys of `values`. A value whose key becomes undefined is dropped. */
export const mapKeys = (list: Variable[], key: (old: string) => string | undefined): Variable[] => list.map((v) => {
  const { values, ...rest } = v
  if (!values) return v
  const next = Object.entries(values).flatMap(([k, x]) => { const to = key(k); return to === undefined ? [] : [[to, x] as const] })
  return next.length ? { ...rest, values: Object.fromEntries(next) } : rest
})

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
export const findEnvironment = (list: Environment[], name: string) => list.find((e) => same(e.name, name))

export function requireEnvironment(list: Environment[], name: string): Environment {
  const hit = findEnvironment(list, name)
  if (!hit) throw new Error(`No environment called "${name}". ${list.length ? `There is: ${list.map((e) => e.name).join(', ')}.` : 'There are none yet.'}`)
  return hit
}

/** The environments named in a flow file, whose names are also the keys. */
export const environmentsIn = (list: Variable[]): Environment[] => [...new Set(list.flatMap((v) => Object.keys(v.values ?? {})))].map((name) => ({ id: name, name }))

/** What is wrong with the names, if anything. */
export function environmentProblem(list: Environment[]): 'empty' | 'double' | undefined {
  if (list.some((e) => !e.name.trim())) return 'empty'
  if (list.some((e, i) => findEnvironment(list, e.name) !== list[i])) return 'double'
  return undefined
}
