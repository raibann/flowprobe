/** `hostOnly` cookies go back to the exact host that set them. `expires` is in milliseconds, and missing for one that lasts as long as the session. */
export type Cookie = { name: string; value: string; domain: string; hostOnly: boolean; path: string; secure: boolean; expires?: number }
/** What a response did to one cookie. A refused one says why: `secure` needs https, and `domain` belongs to another host. */
export type CookieChange = { name: string; value?: string; problem?: 'removed' | 'secure' | 'domain' }

/** Browsers also trust http on these, so a login that needs secure cookies works in development. */
const isLocal = (host: string) => /^(localhost|.+\.localhost|127(\.\d+){3}|\[::1\])$/.test(host)
const isAddress = (host: string) => host.startsWith('[') || /^\d+(\.\d+){3}$/.test(host)
const isSafe = (url: URL) => url.protocol === 'https:' || isLocal(url.hostname)
const inDomain = (host: string, domain: string) => host === domain || (host.endsWith(`.${domain}`) && !isAddress(host))
const inPath = (path: string, base: string) => path === base || (path.startsWith(base) && (base.endsWith('/') || path[base.length] === '/'))

function pair(text: string): [string, string] {
  const at = text.indexOf('=')
  return at < 0 ? [text.trim(), ''] : [text.slice(0, at).trim(), text.slice(at + 1).trim()]
}

const isCookie = (c: Partial<Cookie> | null) => typeof c?.name === 'string' && typeof c.value === 'string' && typeof c.domain === 'string' && typeof c.path === 'string'
  && typeof c.hostOnly === 'boolean' && typeof c.secure === 'boolean' && (c.expires === undefined || typeof c.expires === 'number')

/** The cookies of one run. It follows the rules of a browser for host, path, https and expiry, but knows no list of public suffixes such as co.uk. */
export class CookieJar {
  #list: Cookie[]

  constructor(cookies: unknown = []) {
    this.#list = Array.isArray(cookies) ? cookies.filter(isCookie) : []
  }

  /** The ones that have not expired, oldest first. */
  all(): Cookie[] {
    this.#list = this.#list.filter((c) => c.expires === undefined || c.expires > Date.now())
    return [...this.#list]
  }

  /** Those for a URL, with the longest path first. */
  #for(url: URL): Cookie[] {
    return this.all()
      .filter((c) => (c.hostOnly ? url.hostname === c.domain : inDomain(url.hostname, c.domain)) && inPath(url.pathname, c.path) && (!c.secure || isSafe(url)))
      .sort((a, b) => b.path.length - a.path.length)
  }

  /** Adds the cookies for a URL to the headers of a request. One that was written by hand wins over a kept one with the same name. */
  apply(headers: [string, string][], address: string): [string, string][] {
    const isOwn = ([k]: [string, string]) => k.toLowerCase() === 'cookie'
    const own = headers.filter(isOwn).map(([, v]) => v.trim()).filter(Boolean)
    const names = new Set(own.flatMap((v) => v.split(';').map((x) => pair(x)[0])))
    const kept = this.#for(new URL(address)).filter((c) => !names.has(c.name)).map((c) => (c.name ? `${c.name}=${c.value}` : c.value))
    return kept.length ? [...headers.filter((h) => !isOwn(h)), ['Cookie', [...own, ...kept].join('; ')]] : headers
  }

  /** Takes over the `Set-Cookie` headers of a response from this URL. */
  store(lines: string[], address: string): CookieChange[] {
    const url = new URL(address)
    return lines.flatMap((line): CookieChange[] => {
      const [first, ...rest] = line.split(';')
      const [name, value] = first.includes('=') ? pair(first) : ['', first.trim()]
      if (!name && !value) return []
      const attributes = new Map(rest.map((x) => { const [k, v] = pair(x); return [k.toLowerCase(), v] }))
      const domain = (attributes.get('domain') ?? '').replace(/^\./, '').toLowerCase()
      // A name without a dot, such as "com", would reach every site below it.
      if (domain && domain !== url.hostname && !(domain.includes('.') && inDomain(url.hostname, domain))) return [{ name, problem: 'domain' }]
      const secure = attributes.has('secure')
      if (secure && !isSafe(url)) return [{ name, problem: 'secure' }]
      const given = attributes.get('path') ?? ''
      const cookie: Cookie = {
        name, value, secure, domain: domain || url.hostname, hostOnly: !domain || isAddress(url.hostname),
        path: given.startsWith('/') ? given : url.pathname.slice(0, url.pathname.lastIndexOf('/')) || '/',
      }
      const maxAge = attributes.get('max-age') ?? ''
      const until = /^-?\d+$/.test(maxAge) ? Date.now() + Number(maxAge) * 1000 : Date.parse(attributes.get('expires') ?? '')
      if (!Number.isNaN(until)) cookie.expires = until
      const same = (c: Cookie) => c.name === name && c.domain === cookie.domain && c.path === cookie.path && c.hostOnly === cookie.hostOnly
      this.#list = this.#list.filter((c) => !same(c))
      if (cookie.expires !== undefined && cookie.expires <= Date.now()) return [{ name, problem: 'removed' }]
      this.#list.push(cookie)
      return [{ name, value }]
    })
  }

  /** The value to save as a variable. Decoded, as scripts on a page do before they send a CSRF token back in a header. */
  value(name: string, address: string): string | undefined {
    const named = (list: Cookie[]) => list.filter((c) => c.name === name)
    // A login can also set one for another path or host, such as the one that only the refresh endpoint gets.
    const hit = named(this.#for(new URL(address)))[0] ?? named(this.all()).at(-1)
    if (!hit) return undefined
    try { return decodeURIComponent(hit.value) } catch { return hit.value }
  }
}
