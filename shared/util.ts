import type { Body, FlowDoc, KV, RequestData, RequestSpec, Step } from './types.ts'

/** Whether a request on the canvas really went out and ended, so its result replaces the one before. */
export const wasSent = (s: Step) => !s.inside && s.kind === 'request' && s.request !== undefined && s.status !== 'running' && s.error !== 'Stopped'

/** The contents of a new flow. */
export const startDoc = (): FlowDoc => ({ nodes: [{ id: 'start', type: 'start', position: { x: 0, y: 120 }, data: { kind: 'start' } }], edges: [], variables: [], parallel: false })
/** "Orders/ Admin " becomes "Orders / Admin". */
export const folderPath = (text: string) => text.split('/').map((x) => x.trim()).filter(Boolean).join(' / ')
export const uid = () => crypto.randomUUID().slice(0, 8)
export const kv = (key: string, value = '', enabled = true): KV => ({ id: uid(), key, value, enabled })
export const emptyBody = (): Body => ({ mode: 'none', text: '', fields: [] })
export const emptyRequest = (): RequestSpec => ({ method: 'GET', url: '{{baseUrl}}/', query: [], headers: [], body: emptyBody() })
export const requestNode = (name: string, request: RequestSpec, extra: Partial<RequestData> = {}): RequestData => ({
  kind: 'request', name, request, checks: [], saves: [], timeoutMs: 30_000, ...extra,
})
/** The name of a step, after those of the flow blocks around it. */
export const stepName = (s: Step) => [...(s.inside?.path ?? []), s.name].join(' › ')
export const errorMessage = (e: unknown): string => {
  if (!(e instanceof Error)) return String(e)
  const cause = e.cause as { message?: string; code?: string } | undefined
  return cause ? `${e.message}: ${cause.message || cause.code}` : e.message
}
export const display = (v: unknown): string => (typeof v === 'string' ? v : v === undefined ? '(missing)' : JSON.stringify(v))

/** Reads `data.items[0].id` style paths. An empty path returns the whole value. */
export function getPath(value: unknown, path: string): unknown {
  const keys = path.replace(/^\$\.?/, '').replace(/\[(?:(\d+)|["']([^"']+)["'])\]/g, (_, i, k) => `.${i ?? k}`).split('.').filter(Boolean)
  let cur = value
  for (const k of keys) {
    if (cur === null || typeof cur !== 'object' || !Object.hasOwn(cur, k)) return undefined
    cur = (cur as Record<string, unknown>)[k]
  }
  return cur
}
