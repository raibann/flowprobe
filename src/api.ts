import { t } from './i18n.ts'
import type { Cookie } from '../shared/cookies.ts'
import type { FlowLinks } from '../shared/flows.ts'
import type { LibraryEdit } from '../shared/library.ts'
import type { Collection, Environment, Flow, FlowInfo, LastSent, Row, RunEvent, RunResult, RunSummary, SyncPreview, Variable } from '../shared/types.ts'

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response
  try {
    res = await fetch(`/api/${path}`, { method, headers: { 'content-type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) })
  } catch {
    throw new Error(t('Flowprobe’s server is not responding. Check that it is still running in your terminal.'))
  }
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || t('The server answered with status %n.', { n: res.status }))
  return data as T
}

export type ImportInput = { kind: 'openapi' | 'postman'; text?: string; url?: string; collectionId?: string }

export const api = {
  state: () => call<{ flows: FlowInfo[]; collections: Collection[]; globals: Variable[]; environments: Environment[] }>('GET', 'state'),
  saveEnvironments: (environments: Environment[]) => call<Environment[]>('PUT', 'environments', { environments }),
  saveGlobals: (variables: Variable[]) => call('PUT', 'globals', { variables }),
  flow: (id: string) => call<Flow>('GET', `flows/${id}`),
  saveFlow: (f: Flow) => call('PUT', `flows/${f.id}`, f),
  patchFlow: (id: string, change: { name?: string; folder?: string }) => call('PATCH', `flows/${id}`, change),
  duplicateFlow: (id: string) => call<Flow>('POST', `flows/${id}/duplicate`),
  createFlow: (name: string) => call<Flow>('POST', 'flows', { name }),
  importFlow: (text: string, collectionId?: string) => call<Flow>('POST', 'flow-import', { text, collectionId }),
  deleteFlow: (id: string) => call('DELETE', `flows/${id}`),
  links: (flowId: string, environment: string) => call<FlowLinks>('GET', `flows/${flowId}/links?environment=${encodeURIComponent(environment)}`),
  runs: (flowId: string) => call<RunSummary[]>('GET', `flows/${flowId}/runs`),
  responses: (flowId: string) => call<Record<string, LastSent>>('GET', `flows/${flowId}/responses`),
  clearRuns: (flowId: string) => call('DELETE', `flows/${flowId}/runs`),
  run: (id: string) => call<RunSummary & { result: RunResult }>('GET', `runs/${id}`),
  editCollection: (id: string, edit: LibraryEdit) => call('POST', `collections/${id}`, edit),
  previewImport: (input: ImportInput) => call<{ preview: SyncPreview; text: string; twin?: string }>('POST', 'import/preview', input),
  applyImport: (input: ImportInput) => call<{ flowId?: string; updatedFlows: string[] }>('POST', 'import/apply', input),

  async execute(flowId: string, body: { only?: string; vars?: Record<string, unknown>; cookies?: Cookie[]; environment?: string; rows?: Row[] }, signal: AbortSignal, onEvent: (e: RunEvent) => void) {
    const res = await fetch(`/api/flows/${flowId}/run`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal })
    if (!res.ok || !res.body) throw new Error((await res.json().catch(() => ({}))).error || 'The run could not start.')
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
    let buffer = ''
    let ended = false
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += value
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) {
        const e = JSON.parse(line) as RunEvent
        ended ||= e.type === 'end'
        onEvent(e)
      }
    }
    if (!ended) throw new Error('The connection to the server was lost during the run.')
  },
}
