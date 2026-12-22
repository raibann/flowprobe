import type { FormField, ImportedCollection, ImportedOp, KV } from './types.ts'
import { emptyBody, kv } from './util.ts'

type Obj = Record<string, any>

/** Reads Postman collections exported in the v2.0 or v2.1 format. */
export function parsePostman(text: string): ImportedCollection {
  let doc: Obj
  try {
    doc = JSON.parse(text)
  } catch (e) {
    throw new Error(`The collection is not valid JSON: ${(e as Error).message}`)
  }
  doc = doc?.collection ?? doc
  if (!Array.isArray(doc?.item) || !doc.info) throw new Error('This is not a Postman collection. Export it from Postman as "Collection v2.1".')
  const warnings = new Set<string>()
  const ops: ImportedOp[] = []
  const keys = new Set<string>()
  const variables = new Map<string, string>()
  for (const v of doc.variable ?? []) if (v.key) variables.set(v.key, String(v.value ?? ''))

  const list = (rows: any): KV[] => (Array.isArray(rows) ? rows : []).filter((r: Obj) => r?.key).map((r: Obj) => kv(r.key, String(r.value ?? ''), !r.disabled))

  const applyAuth = (auth: Obj | undefined, headers: KV[], query: KV[]) => {
    if (!auth || auth.type === 'noauth') return
    const raw = auth[auth.type]
    const get = (k: string) => String((Array.isArray(raw) ? raw.find((x: Obj) => x.key === k)?.value : raw?.[k]) ?? '')
    if (auth.type === 'bearer') headers.unshift(kv('Authorization', `Bearer ${get('token')}`))
    else if (auth.type === 'apikey') (get('in') === 'query' ? query : headers).push(kv(get('key'), get('value')))
    else if (auth.type === 'basic') {
      headers.unshift(kv('Authorization', 'Basic {{basicAuth}}'))
      variables.set('basicAuth', variables.get('basicAuth') ?? '')
      warnings.add('Basic auth uses the variable basicAuth. Set it to the base64 of "username:password".')
    } else warnings.add(`"${auth.type}" authentication is not supported. Add its header by hand.`)
  }

  const walk = (items: Obj[], folder: string, inherited: Obj | undefined) => {
    for (const it of items) {
      const auth = it.auth ?? inherited
      if (Array.isArray(it.item)) {
        walk(it.item, folder ? `${folder} / ${it.name}` : it.name, auth)
        continue
      }
      if (!it.request) continue
      const r: Obj = typeof it.request === 'string' ? { url: it.request, method: 'GET' } : it.request
      if (it.event?.some((e: Obj) => e.script?.exec?.join('').trim())) {
        warnings.add('Pre-request and test scripts are not run. Recreate them as saved variables and checks.')
      }
      const rawUrl = String((typeof r.url === 'string' ? r.url : r.url?.raw) ?? '')
      let url = rawUrl.split('?')[0]
      const query = typeof r.url === 'object' && r.url.query ? list(r.url.query) : [...new URLSearchParams(rawUrl.split('?')[1] ?? '')].map(([k, v]) => kv(k, v))
      for (const v of r.url?.variable ?? []) {
        if (!v.key) continue
        url = url.replace(new RegExp(`/:${v.key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=/|$)`), () => `/${v.value || `{{${v.key}}}`}`)
        if (!v.value) variables.set(v.key, variables.get(v.key) ?? '')
      }
      if (url && !/^(https?:|\{\{)/.test(url)) url = `http://${url}`
      const headers = list(r.header)
      applyAuth(r.auth ?? auth, headers, query)
      const body = emptyBody()
      if (r.body?.mode === 'raw') {
        const json = r.body.options?.raw?.language === 'json' || /^\s*[[{]/.test(r.body.raw ?? '')
        Object.assign(body, { mode: r.body.raw ? (json ? 'json' : 'text') : 'none', text: r.body.raw ?? '' })
      } else if (r.body?.mode === 'urlencoded') Object.assign(body, { mode: 'urlencoded', fields: list(r.body.urlencoded) })
      else if (r.body?.mode === 'formdata') {
        Object.assign(body, { mode: 'form', fields: list(r.body.formdata) as FormField[] })
        if (r.body.formdata?.some((f: Obj) => f.type === 'file')) warnings.add('Postman exports do not include files. Choose them again in each upload request.')
      } else if (r.body?.mode === 'graphql') {
        let vars: unknown = {}
        try { vars = JSON.parse(r.body.graphql?.variables || '{}') } catch { warnings.add(`GraphQL variables in "${it.name}" are not valid JSON and were left out.`) }
        Object.assign(body, { mode: 'json', text: JSON.stringify({ query: r.body.graphql?.query ?? '', variables: vars }, null, 2) })
      } else if (r.body?.mode) warnings.add(`The "${r.body.mode}" body in "${it.name}" is not supported.`)
      const label = folder ? `${folder} / ${it.name}` : it.name
      let opKey = String(it.id ?? it._postman_id ?? label)
      for (let i = 2; keys.has(opKey); i++) opKey = `${label} (${i})`
      keys.add(opKey)
      ops.push({ opKey, name: it.name || url, folder, request: { method: (r.method ?? 'GET').toUpperCase(), url, query, headers, body } })
    }
  }
  walk(doc.item, '', doc.auth)
  if (!ops.length) throw new Error('The collection has no requests to import.')
  return { name: doc.info.name ?? 'Postman collection', kind: 'postman', ops, warnings: [...warnings], variables: [...variables].map(([key, value]) => ({ key, value })) }
}
