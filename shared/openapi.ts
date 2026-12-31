import { parse } from 'yaml'
import { schemaReader } from './contract.ts'
import type { Body, FormField, ImportedCollection, ImportedOp, KV } from './types.ts'
import { emptyBody, kv } from './util.ts'

type Obj = Record<string, any>
const METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options']

/** Reads OpenAPI 3.x and Swagger 2.0 documents, as JSON or YAML. */
export function parseOpenApi(text: string, sourceUrl?: string | null): ImportedCollection {
  let doc: Obj
  try {
    doc = parse(text, { maxAliasCount: 1000 })
  } catch (e) {
    throw new Error(`The spec is not valid JSON or YAML: ${(e as Error).message}`)
  }
  if (!doc || typeof doc !== 'object' || !(doc.openapi || doc.swagger) || !doc.paths) {
    throw new Error('This is not an OpenAPI or Swagger document (no "openapi" or "swagger" version with "paths").')
  }
  const warnings = new Set<string>()
  const v2 = Boolean(doc.swagger)

  const deref = (o: any): any => {
    for (let i = 0; o && typeof o === 'object' && typeof o.$ref === 'string'; i++) {
      if (!o.$ref.startsWith('#/') || i > 20) {
        warnings.add(`Skipped reference ${o.$ref}: only references inside the same file are supported.`)
        return {}
      }
      const target = o.$ref.slice(2).split('/').reduce((cur: any, k: string) => cur?.[decodeURIComponent(k).replace(/~1/g, '/').replace(/~0/g, '~')], doc)
      if (target === undefined) warnings.add(`Reference ${o.$ref} points to nothing.`)
      o = target ?? {}
    }
    return o ?? {}
  }

  const example = (schemaIn: any, depth = 0): any => {
    const s = deref(schemaIn)
    if (s.example !== undefined) return s.example
    if (Array.isArray(s.examples) && s.examples.length) return s.examples[0]
    if (s.default !== undefined) return s.default
    if (s.const !== undefined) return s.const
    if (s.enum?.length) return s.enum[0]
    if (depth > 6) return null
    if (s.allOf) return Object.assign({}, ...s.allOf.map((x: any) => example(x, depth + 1)), s.properties ? example({ properties: s.properties }, depth + 1) : {})
    if (s.oneOf?.length || s.anyOf?.length) return example((s.oneOf ?? s.anyOf)[0], depth + 1)
    const type = Array.isArray(s.type) ? s.type.find((t: string) => t !== 'null') : s.type
    if (type === 'object' || s.properties) {
      return Object.fromEntries(Object.entries(s.properties ?? {}).filter(([, p]) => !deref(p).readOnly).map(([k, p]) => [k, example(p, depth + 1)]))
    }
    if (type === 'array') return [example(s.items, depth + 1)]
    if (type === 'integer' || type === 'number') return s.minimum ?? 0
    if (type === 'boolean') return true
    if (s.format === 'date-time') return '2026-01-01T09:00:00Z'
    if (s.format === 'date') return '2026-01-01'
    if (s.format === 'email') return 'user@example.com'
    if (s.format === 'uuid') return '00000000-0000-4000-8000-000000000000'
    return type === 'string' || !type ? 'string' : null
  }
  const text_ = (v: unknown) => (v === undefined || v === null ? '' : typeof v === 'string' ? v : JSON.stringify(v))
  const fieldsOf = (schema: any): FormField[] => {
    const s = deref(schema)
    return Object.entries(s.properties ?? {}).map(([k, p]) => {
      const prop = deref(p)
      const isFile = prop.format === 'binary' || prop.contentMediaType !== undefined
      return kv(k, isFile ? '' : text_(example(p)))
    })
  }

  let base = ''
  if (v2) {
    const origin = doc.host ? `${doc.schemes?.includes('https') || !doc.schemes ? 'https' : doc.schemes[0]}://${doc.host}` : ''
    base = origin + (doc.basePath ?? '')
  } else {
    const server = doc.servers?.[0]
    base = (server?.url ?? '').replace(/\{(\w+)\}/g, (_: string, n: string) => server.variables?.[n]?.default ?? n)
  }
  if (!/^https?:/.test(base) && sourceUrl) base = new URL(base || '/', sourceUrl).href
  base = base.replace(/\/$/, '')

  const variables = new Map<string, string>([['baseUrl', base]])
  const schemes: Obj = (v2 ? doc.securityDefinitions : doc.components?.securitySchemes) ?? {}
  const auth = (security: any): { headers: KV[]; query: KV[] } => {
    const out = { headers: [] as KV[], query: [] as KV[] }
    for (const name of Object.keys(security?.[0] ?? {})) {
      const s = deref(schemes[name])
      if (s.type === 'apiKey' && (s.in === 'header' || s.in === 'query')) {
        out[s.in === 'header' ? 'headers' : 'query'].push(kv(s.name, '{{apiKey}}'))
        variables.set('apiKey', '')
      } else if (s.type === 'basic' || (s.type === 'http' && s.scheme?.toLowerCase() === 'basic')) {
        out.headers.push(kv('Authorization', 'Basic {{basicAuth}}'))
        variables.set('basicAuth', '')
      } else if (s.type === 'oauth2' || s.type === 'openIdConnect' || s.type === 'http') {
        out.headers.push(kv('Authorization', 'Bearer {{accessToken}}'))
        variables.set('accessToken', '')
      } else warnings.add(`Security scheme "${name}" is not supported, so its credentials were not added.`)
    }
    return out
  }

  const contracts = schemaReader(deref, { modern: /^3\.[1-9]/.test(String(doc.openapi)) })
  const ops: ImportedOp[] = []
  const keys = new Set<string>()
  for (const [path, itemIn] of Object.entries<any>(doc.paths)) {
    const item = deref(itemIn)
    for (const m of METHODS) {
      const op = item[m]
      if (!op) continue
      const params = new Map<string, Obj>()
      for (const raw of [...(item.parameters ?? []), ...(op.parameters ?? [])]) {
        const p = deref(raw)
        if (p.name) params.set(`${p.in}:${p.name}`, p)
      }
      const { headers, query } = auth(op.security ?? doc.security)
      const body: Body = emptyBody()
      for (const p of params.values()) {
        const value = text_(p.example ?? (p.required ? example(p.schema ?? p) : p.schema?.default))
        if (p.in === 'query') query.push(kv(p.name, value, Boolean(p.required)))
        else if (p.in === 'header') headers.push(kv(p.name, value, Boolean(p.required)))
        else if (p.in === 'body') Object.assign(body, { mode: 'json', text: JSON.stringify(example(p.schema), null, 2) })
        else if (p.in === 'formData') {
          const types: string[] = op.consumes ?? doc.consumes ?? []
          body.mode = p.type === 'file' || types.includes('multipart/form-data') ? 'form' : body.mode === 'none' ? 'urlencoded' : body.mode
          body.fields.push(kv(p.name, p.type === 'file' ? '' : value))
        } else if (p.in === 'path') variables.set(p.name, variables.get(p.name) ?? '')
      }
      const content: Obj = deref(op.requestBody).content ?? {}
      const type = Object.keys(content).find((t) => /json/i.test(t)) ?? Object.keys(content)[0]
      if (type) {
        const media = content[type]
        const sample = media.example ?? (media.examples ? deref(Object.values(media.examples)[0]).value : undefined)
        if (/json/i.test(type)) Object.assign(body, { mode: 'json', text: JSON.stringify(sample ?? example(media.schema), null, 2) })
        else if (/multipart/.test(type)) Object.assign(body, { mode: 'form', fields: fieldsOf(media.schema) })
        else if (/urlencoded/.test(type)) Object.assign(body, { mode: 'urlencoded', fields: fieldsOf(media.schema) })
        else {
          Object.assign(body, { mode: 'text', text: text_(sample) })
          headers.push(kv('Content-Type', type))
        }
      }
      const method = m.toUpperCase()
      let opKey = op.operationId || `${method} ${path}`
      if (keys.has(opKey)) opKey = `${method} ${path}`
      keys.add(opKey)
      const responses = contracts.read(op.responses, v2 ? (op.produces ?? doc.produces ?? []) : undefined)
      ops.push({
        opKey, name: op.summary || op.operationId || `${method} ${path}`, folder: op.tags?.[0] ?? '',
        request: { method, url: `{{baseUrl}}${path.replace(/\{([^}]+)\}/g, '{{$1}}')}`, query, headers, body },
        ...(responses && { responses }),
      })
    }
  }
  if (!ops.length) throw new Error('The spec has no endpoints to import.')
  return { name: doc.info?.title ?? 'Imported API', kind: 'openapi', ops, schemas: contracts.schemas, warnings: [...warnings], variables: [...variables].map(([key, value]) => ({ key, value })) }
}
