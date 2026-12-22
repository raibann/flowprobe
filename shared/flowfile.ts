import type { Flow, FlowDoc } from './types.ts'
import { uid } from './util.ts'

/** Portable JSON for sharing and CI. Secret values are left out. */
export const exportFlow = (f: Flow): string =>
  JSON.stringify({ flowprobe: 1, name: f.name, doc: { ...f.doc, variables: f.doc.variables.map((v) => (v.secret ? { ...v, value: '' } : v)) } }, null, 2)

export function importFlow(text: string): Flow {
  let data: { flowprobe?: number; name?: string; doc?: FlowDoc }
  try {
    data = JSON.parse(text)
  } catch (e) {
    throw new Error(`The flow file is not valid JSON: ${(e as Error).message}`)
  }
  const d = data?.doc
  if (data?.flowprobe !== 1 || !Array.isArray(d?.nodes) || !Array.isArray(d.edges) || !Array.isArray(d.variables)) throw new Error('This is not a Flowprobe flow file.')
  return { id: uid(), name: String(data.name || 'Imported flow'), doc: { ...d, parallel: Boolean(d.parallel) } }
}
