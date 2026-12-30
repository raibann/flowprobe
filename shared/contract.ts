import { SENSITIVE } from './redact.ts'
import type { CheckResult, ResponseData, Responses, Schema, Schemas } from './types.ts'

type Obj = Record<string, any>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Media types with one JSON value. Some generators write "any type" when they mean JSON. */
const JSON_TYPE = /([/+]json|\*\/\*|application\/\*)\s*(;|$)/i

const COPIED: Record<string, (v: unknown) => boolean> = {
  type: (v) => typeof v === 'string' || Array.isArray(v),
  enum: Array.isArray, const: () => true, required: Array.isArray, pattern: (v) => typeof v === 'string', format: (v) => typeof v === 'string',
  nullable: (v) => v === true, writeOnly: (v) => v === true, uniqueItems: (v) => v === true,
  ...Object.fromEntries(['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf', 'minLength', 'maxLength', 'minItems', 'maxItems', 'minProperties', 'maxProperties'].map((k) => [k, (v: unknown) => typeof v === 'number'])),
}

/**
 * Copies the parts of response schemas that can be checked, without descriptions and examples.
 * References stay references, and their targets are gathered in `schemas`, so recursive ones work.
 */
export function schemaReader(deref: (o: any) => any, { modern }: { modern: boolean }) {
  const schemas: Schemas = {}
  const copy = (s: unknown): Schema => {
    if (typeof s === 'boolean') return s
    if (!isObj(s)) return {}
    const out: Obj = {}
    if (typeof s.$ref === 'string') {
      out.$ref = s.$ref
      if (!Object.hasOwn(schemas, s.$ref)) {
        schemas[s.$ref] = {}
        schemas[s.$ref] = copy(deref(s))
      }
    }
    if (s.nullable === true || s['x-nullable'] === true) out.nullable = true
    // Before OpenAPI 3.1, anything else next to a reference has no meaning.
    if (out.$ref && !modern) return out
    for (const [k, ok] of Object.entries(COPIED)) if (s[k] !== undefined && ok(s[k])) out[k] = s[k]
    // Before OpenAPI 3.1, these only say whether the limit itself is excluded.
    if (s.exclusiveMinimum === true && out.minimum !== undefined) { out.exclusiveMinimum = out.minimum; delete out.minimum }
    if (s.exclusiveMaximum === true && out.maximum !== undefined) { out.exclusiveMaximum = out.maximum; delete out.maximum }
    for (const k of ['allOf', 'anyOf', 'oneOf', 'prefixItems']) if (Array.isArray(s[k]) && s[k].length) out[k] = s[k].map(copy)
    for (const k of ['items', 'not', 'additionalProperties']) if (isObj(s[k]) || typeof s[k] === 'boolean') out[k] = copy(s[k])
    for (const k of ['properties', 'patternProperties']) if (isObj(s[k])) out[k] = Object.fromEntries(Object.entries(s[k]).map(([name, p]) => [name, copy(p)]))
    return out
  }
  /** `produces` is only used by Swagger 2, where the types are not part of the response. */
  const read = (responses: unknown, produces?: string[]): Responses | undefined => {
    const out: Responses = {}
    for (const [status, raw] of Object.entries(isObj(responses) ? responses : {})) {
      if (!/^(\d{3}|\dXX|default)$/i.test(status)) continue
      const r = deref(raw)
      const content: Obj = produces ? (r.schema && deref(r.schema).type !== 'file' ? Object.fromEntries((produces.length ? produces : ['application/json']).map((t) => [t, r])) : {}) : isObj(r.content) ? r.content : {}
      const types = Object.keys(content)
      const type = types.find((t) => /^application\/json/i.test(t)) ?? types.find((t) => JSON_TYPE.test(t))
      const schema = type && deref(content[type]).schema
      // A status without a schema is kept too, because "default" does not apply to it.
      out[status.toUpperCase() === 'DEFAULT' ? 'default' : status.toUpperCase()] = schema === undefined || schema === '' ? {} : { schema: copy(schema), ...(types.some((t) => !JSON_TYPE.test(t) || t.includes('*')) && { loose: true }) }
    }
    return Object.values(out).some((r) => r.schema !== undefined) ? out : undefined
  }
  return { schemas, read }
}

/** The schemas that these responses need, directly or through others. */
export function usedSchemas(of: (Responses | undefined)[], schemas: Schemas = {}): Schemas {
  const out: Schemas = {}
  const visit = (v: unknown): void => {
    if (Array.isArray(v)) return v.forEach(visit)
    if (!isObj(v)) return
    if (typeof v.$ref === 'string' && Object.hasOwn(schemas, v.$ref) && !Object.hasOwn(out, v.$ref)) {
      out[v.$ref] = schemas[v.$ref]
      visit(out[v.$ref])
    }
    Object.values(v).forEach(visit)
  }
  visit(of)
  return out
}

/** Puts the schemas of two APIs together. `move` corrects the references in responses that belong to `more`. */
export function joinSchemas(schemas: Schemas, more: Schemas): { schemas: Schemas; move: (r: Responses) => Responses } {
  const clash = Object.keys(more).some((k) => Object.hasOwn(schemas, k) && JSON.stringify(schemas[k]) !== JSON.stringify(more[k]))
  if (!clash) return { schemas: { ...schemas, ...more }, move: (r) => r }
  let n = 2
  while (Object.keys(schemas).some((k) => k.startsWith(`${n}:`))) n++
  // All of them get a new name, because two that look the same can point to different ones.
  const rename = <T>(v: T): T => JSON.parse(JSON.stringify(v), (k, x) => (k === '$ref' && typeof x === 'string' ? `${n}:${x}` : x))
  return { schemas: { ...schemas, ...Object.fromEntries(Object.entries(more).map(([k, s]) => [`${n}:${k}`, rename(s)])) }, move: rename }
}

/** What the spec says about a status: the status itself, then a range such as 2XX, then the default. */
export const responseFor = (responses: Responses, status: number) => responses[status] ?? responses[`${Math.floor(status / 100)}XX`] ?? responses.default
export const checkedStatuses = (responses: Responses = {}) => Object.keys(responses).filter((s) => responses[s].schema !== undefined)

/** Plain differences between what two versions of a spec say about the responses of an endpoint. */
export function responseChanges(a: Responses = {}, aSchemas: Schemas | undefined, b: Responses = {}, bSchemas: Schemas | undefined): string[] {
  const full = (r: Responses, s: string, schemas?: Schemas) => JSON.stringify([r[s], usedSchemas([{ [s]: r[s] }], schemas)])
  const [before, after] = [checkedStatuses(a), checkedStatuses(b)]
  return [
    ...after.filter((s) => !before.includes(s)).map((s) => `Response schema for ${s} added`),
    ...after.filter((s) => before.includes(s) && full(a, s, aSchemas) !== full(b, s, bSchemas)).map((s) => `Response schema for ${s} changed`),
    ...before.filter((s) => !after.includes(s)).map((s) => `Response schema for ${s} removed`),
  ]
}

/** `rule` completes the sentence that starts with the path. */
type Miss = { path: string; rule: string; actual: string }
const TYPES: Record<string, [string, (v: unknown) => boolean]> = {
  string: ['a string', (v) => typeof v === 'string'],
  integer: ['a whole number', Number.isInteger],
  number: ['a number', (v) => typeof v === 'number'],
  boolean: ['true or false', (v) => typeof v === 'boolean'],
  array: ['a list', Array.isArray],
  object: ['an object', isObj],
  null: ['null', (v) => v === null],
}
const FORMATS: Record<string, [string, RegExp]> = {
  // Many servers leave out the time zone, so it is not required.
  'date-time': ['a date and time', /^\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:?\d\d)?$/i],
  date: ['a date', /^\d{4}-\d\d-\d\d$/],
  uuid: ['a UUID', /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i],
  email: ['an email address', /^[^\s@]+@[^\s@]+$/],
}
const regex = (pattern: string) => {
  for (const flags of ['u', '']) try { return new RegExp(pattern, flags) } catch {}
  return undefined
}
const show = (v: unknown, path: string) =>
  Array.isArray(v) ? `a list of ${v.length}` : isObj(v) ? 'an object'
  // The command line prints this, so it must not contain a token or password.
  : SENSITIVE.test(path.split(/[.[]/).findLast((x) => !/^\d+\]$/.test(x)) ?? '') && v !== null ? `a ${typeof v}` : JSON.stringify(v)
const at = (path: string, key: string) => (/^[\p{L}_$][\p{L}\p{N}_$-]*$/u.test(key) ? `${path}${path && '.'}${key}` : `${path}["${key}"]`)

function findMisses(root: Schema, body: unknown, schemas: Schemas): Miss[] {
  /** References being followed, so one that leads back to itself ends. */
  const open = new Set<string>()

  const visit = (schema: Schema, value: unknown, path: string): Miss[] => {
    const miss = (rule: string, actual = show(value, path)): Miss => ({ path, rule, actual })
    if (schema === false) return [miss('is not sent')]
    if (schema === true || !isObj(schema)) return []
    if (value === null && schema.nullable) return []
    const out: Miss[] = []
    if (schema.$ref) {
      const key = `${schema.$ref} ${path}`
      if (!open.has(key) && Object.hasOwn(schemas, schema.$ref)) {
        open.add(key)
        out.push(...visit(schemas[schema.$ref], value, path))
        open.delete(key)
      }
    }

    const types: string[] = schema.type === undefined ? [] : [schema.type].flat()
    if (types.length && types.every((t) => TYPES[t] && !TYPES[t][1](value))) return [...out, miss(`is ${types.map((t) => TYPES[t][0]).join(' or ')}`)]
    const same = (v: unknown) => JSON.stringify(v) === JSON.stringify(value)
    if (schema.enum && !schema.enum.some(same)) out.push(miss(`is one of ${schema.enum.slice(0, 10).map((v: unknown) => JSON.stringify(v)).join(', ')}${schema.enum.length > 10 ? ', …' : ''}`))
    if (schema.const !== undefined && !same(schema.const)) out.push(miss(`is ${JSON.stringify(schema.const)}`))

    if (typeof value === 'number') {
      if (value < schema.minimum) out.push(miss(`is at least ${schema.minimum}`))
      if (value > schema.maximum) out.push(miss(`is at most ${schema.maximum}`))
      if (value <= schema.exclusiveMinimum) out.push(miss(`is more than ${schema.exclusiveMinimum}`))
      if (value >= schema.exclusiveMaximum) out.push(miss(`is less than ${schema.exclusiveMaximum}`))
      const times = value / schema.multipleOf
      if (schema.multipleOf > 0 && Math.abs(times - Math.round(times)) > 1e-9 * Math.max(1, Math.abs(times))) out.push(miss(`is a multiple of ${schema.multipleOf}`))
    } else if (typeof value === 'string') {
      const length = [...value].length
      if (length < schema.minLength) out.push(miss(`has at least ${schema.minLength} characters`))
      if (length > schema.maxLength) out.push(miss(`has at most ${schema.maxLength} characters`))
      if (schema.pattern && regex(schema.pattern)?.test(value) === false) out.push(miss(`matches ${schema.pattern}`))
      const format = Object.hasOwn(FORMATS, schema.format ?? '') ? FORMATS[schema.format] : undefined
      if (format && !format[1].test(value)) out.push(miss(`is ${format[0]}`))
    } else if (Array.isArray(value)) {
      if (value.length < schema.minItems) out.push(miss(`has at least ${schema.minItems} items`))
      if (value.length > schema.maxItems) out.push(miss(`has at most ${schema.maxItems} items`))
      if (schema.uniqueItems && new Set(value.map((v) => JSON.stringify(v))).size < value.length) out.push(miss('has no item twice'))
      value.forEach((v, i) => { const s = schema.prefixItems?.[i] ?? schema.items; if (s !== undefined) for (const m of visit(s, v, `${path}[${i}]`)) out.push(m) })
    } else if (isObj(value)) {
      const props: Record<string, Schema> = schema.properties ?? {}
      const prop = (k: string) => (Object.hasOwn(props, k) ? props[k] : undefined)
      const target = (s?: Schema) => (isObj(s) && s.$ref && isObj(schemas[s.$ref]) ? { ...(schemas[s.$ref] as Obj), ...s } : s)
      for (const k of schema.required ?? []) {
        const p = target(prop(k))
        // Fields such as a password are only required in requests.
        if (!Object.hasOwn(value, k) && !(isObj(p) && p.writeOnly)) out.push({ path: at(path, k), rule: 'exists', actual: '(missing)' })
      }
      const size = Object.keys(value).length
      if (size < schema.minProperties) out.push(miss(`has at least ${schema.minProperties} fields`, `${size}`))
      if (size > schema.maxProperties) out.push(miss(`has at most ${schema.maxProperties} fields`, `${size}`))
      const patterns = Object.entries<Schema>(schema.patternProperties ?? {}).map(([p, s]) => [regex(p), s] as const)
      for (const [k, v] of Object.entries(value)) {
        const own = [prop(k), ...patterns.filter(([p]) => p?.test(k)).map(([, s]) => s)].filter((s) => s !== undefined)
        for (const s of own.length ? own : schema.additionalProperties !== undefined ? [schema.additionalProperties as Schema] : []) out.push(...visit(s, v, at(path, k)))
      }
    }

    for (const s of schema.allOf ?? []) out.push(...visit(s, value, path))
    for (const [word, options] of [['one', schema.anyOf], ['exactly one', schema.oneOf]] as const) {
      if (!options) continue
      const results: Miss[][] = options.map((s: Schema) => visit(s, value, path))
      const fits = results.filter((r) => !r.length).length
      if (fits === 1 || (fits && word === 'one')) continue
      // When only one option has the right type, its own problems say more.
      const near = results.filter((r) => r.length && !r.some((m) => m.path === path))
      if (!fits && near.length === 1) out.push(...near[0])
      else out.push(miss(`matches ${word} of the ${options.length} schemas in the spec`, fits ? `${fits} that match` : undefined))
    }
    if (schema.not !== undefined && !visit(schema.not, value, path).length) out.push(miss('does not match a schema that the spec rules out'))
    return out
  }
  return visit(root, body, '')
}

const MAX_SHOWN = 10

/** Compares a response with the spec. Returns nothing when the spec has no schema for its status. `json` is the parsed body. */
export function checkContract(responses: Responses, schemas: Schemas, res: ResponseData, json: unknown): CheckResult[] {
  const found = responseFor(responses, res.status)
  if (found?.schema === undefined) return []
  const result = (text: string, ok: boolean, actual: string): CheckResult => ({ label: `API spec: ${text}`, ok, actual })
  if (json === undefined) {
    if (found.loose) return []
    return [result('body is JSON', false, res.size ? (res.headers.find(([k]) => k.toLowerCase() === 'content-type')?.[1] ?? 'another type') : 'an empty body')]
  }
  // The same mistake in every item of a list is one problem.
  const groups = new Map<string, Miss & { paths: Set<string> }>()
  for (const m of findMisses(found.schema, json, schemas)) {
    const key = `${m.path.replace(/\[\d+\]/g, '[]')} ${m.rule}`
    const group = groups.get(key)
    if (group) group.paths.add(m.path)
    else groups.set(key, { ...m, paths: new Set([m.path]) })
  }
  if (!groups.size) return [result(`body matches status ${res.status}`, true, '')]
  const all = [...groups.values()].map((m) => result(`${m.path || 'body'} ${m.rule}`, false, m.paths.size > 1 ? `${m.actual}, and ${m.paths.size - 1} more like it` : m.actual))
  return all.length > MAX_SHOWN ? [...all.slice(0, MAX_SHOWN), result('no other differences', false, `${all.length - MAX_SHOWN} more`)] : all
}
