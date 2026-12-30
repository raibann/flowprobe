import type { Sender } from '../shared/types.ts'

const MAX_BYTES = 10 * 1024 * 1024
const MAX_REDIRECTS = 20
const TEXTUAL = /^text\/|json|xml|javascript|urlencoded|yaml|graphql|csv/i

/** In a container, localhost is the container itself. This sends those requests to the computer that runs it, except for the demo API on our own port. */
export function viaGateway(address: string, gateway = process.env.FLOWPROBE_HOST_GATEWAY, ownPort = process.env.PORT || '4455') {
  const url = new URL(address)
  if (!gateway || !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(url.hostname) || url.port === ownPort) return address
  url.hostname = gateway
  return url.href
}

/** Not sent on to another server, as in a browser. The jar decides again which cookies that one gets. */
const PRIVATE = /^(authorization|proxy-authorization|cookie|host)$/i

/** Where a redirect leads, and how to ask there. */
function redirected(res: Response, from: { method: string; url: string; headers: [string, string][]; body?: BodyInit }): typeof from | undefined {
  const location = [301, 302, 303, 307, 308].includes(res.status) && res.headers.get('location')
  if (!location) return undefined
  // Headers are read as Latin-1, but servers write UTF-8.
  const url = new URL(Buffer.from(location, 'latin1').toString('utf8'), from.url)
  if (!/^https?:$/.test(url.protocol)) throw new Error(`The server redirects to ${url.protocol}, and only http and https can be followed.`)
  const away = url.origin !== new URL(from.url).origin
  const plain = res.status === 303 ? !/^(GET|HEAD)$/.test(from.method) : from.method === 'POST' && res.status < 303
  const headers = from.headers.filter(([k]) => !(away && PRIVATE.test(k)) && !(plain && /^content-/i.test(k)))
  return plain ? { method: 'GET', url: url.href, headers } : { ...from, url: url.href, headers }
}

/** Sends a prepared request from this machine, so browser CORS rules do not apply. Redirects are followed here, because a login often sets its cookie on one. */
export const send: Sender = async (req, signal, jar, onCookies) => {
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
    let next = { method: req.method, url: req.url, headers, body }
    let res: Response
    for (let hop = 0; ; hop++) {
      res = await fetch(viaGateway(next.url), { method: next.method, headers: jar?.apply(next.headers, next.url) ?? next.headers, body: next.body, redirect: 'manual', signal: AbortSignal.any([signal, timeout]) })
      const changes = jar?.store(res.headers.getSetCookie(), next.url)
      if (changes?.length) onCookies?.(changes)
      const target = redirected(res, next)
      if (!target) break
      await res.body?.cancel()
      if (hop >= MAX_REDIRECTS) throw new Error(`The server redirects more than ${MAX_REDIRECTS} times.`)
      next = { body: undefined, ...target }
    }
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
