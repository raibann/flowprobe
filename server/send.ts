import type { Sender } from '../shared/types.ts'

const MAX_BYTES = 10 * 1024 * 1024
const TEXTUAL = /^text\/|json|xml|javascript|urlencoded|yaml|graphql|csv/i

/** Sends a prepared request from this machine, so browser CORS rules do not apply. */
export const send: Sender = async (req, signal) => {
  let body: BodyInit | undefined
  if (req.body?.type === 'text') body = req.body.text
  else if (req.body) {
    const form = new FormData()
    for (const f of req.body.fields) {
      if (f.file) form.append(f.key, new Blob([Buffer.from(f.file.base64, 'base64')], { type: f.file.type }), f.file.name)
      else form.append(f.key, f.value)
    }
    body = form
  }
  // A hand-written multipart header would lack the boundary, so fetch has to set it.
  const headers = req.headers.filter(([k]) => !(req.body?.type === 'form' && k.toLowerCase() === 'content-type'))
  const timeout = AbortSignal.timeout(req.timeoutMs)
  try {
    const res = await fetch(req.url, { method: req.method, headers, body, signal: AbortSignal.any([signal, timeout]) })
    const chunks: Uint8Array[] = []
    let size = 0
    for await (const chunk of res.body ?? []) {
      size += chunk.length
      if (size > MAX_BYTES) throw new Error('The response is larger than 10 MB.')
      chunks.push(chunk)
    }
    const bytes = Buffer.concat(chunks)
    const type = res.headers.get('content-type') ?? ''
    const isText = !type || TEXTUAL.test(type)
    return {
      status: res.status, statusText: res.statusText, headers: [...res.headers], size,
      body: isText ? bytes.toString('utf8') : '',
      ...(isText ? {} : { base64: bytes.toString('base64') }),
    }
  } catch (e) {
    if (timeout.aborted) throw new Error(`No complete response within ${req.timeoutMs} ms.`)
    throw e
  }
}
