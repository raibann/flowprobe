import type { RunResult, Variable } from './types.ts'

const MASK = '••••••'
export const SENSITIVE = /token|secret|password|passwd|api[-_]?key|credential|basicauth/i
const SENSITIVE_HEADER = /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key)$/i
const JSON_SECRET = /("[^"]*(?:token|secret|password|api_?key)[^"]*"\s*:\s*)"(?:[^"\\]|\\.)*"/gi
const MAX_BODY = 200_000

/** Removes credentials and trims large bodies before a result is stored or exported. */
export function redact(result: RunResult, variables: Variable[]): RunResult {
  const secretNames = new Set(variables.filter((v) => v.secret).map((v) => v.key))
  const isSecret = (name: string) => secretNames.has(name) || SENSITIVE.test(name)
  const values = new Set<string>()
  const collect = (name: string, v: unknown) => {
    if (isSecret(name) && typeof v === 'string' && v.length >= 4) values.add(v)
  }
  for (const v of variables) collect(v.key, v.value)
  for (const [k, v] of Object.entries(result.variables)) collect(k, v)
  for (const s of result.steps) for (const [k, v] of Object.entries(s.saved ?? {})) collect(k, v)
  for (const v of [...values]) values.add(encodeURIComponent(v)).add(JSON.stringify(v).slice(1, -1))
  const ordered = [...values].sort((a, b) => b.length - a.length)

  const clean = (v: any, key = ''): any => {
    if (typeof v === 'string') {
      let out = v
      for (const s of ordered) out = out.replaceAll(s, MASK)
      return out.replace(JSON_SECRET, `$1"${MASK}"`)
    }
    if (Array.isArray(v)) {
      if (key === 'headers') return v.map(([k, x]) => [k, SENSITIVE_HEADER.test(k) ? MASK : clean(x)])
      return v.map((x) => clean(x))
    }
    if (v && typeof v === 'object') {
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, (key === 'saved' || key === 'variables') && isSecret(k) ? MASK : clean(x, k)]))
    }
    return v
  }
  const trimmed = {
    ...result,
    steps: result.steps.map((s) => {
      if (!s.response) return s
      const { base64, ...response } = s.response
      if (response.body.length > MAX_BODY) response.body = `${response.body.slice(0, MAX_BODY)}\n… trimmed`
      if (base64 && base64.length <= MAX_BODY) return { ...s, response: { ...response, base64 } }
      return { ...s, response }
    }),
  }
  return clean(trimmed)
}
