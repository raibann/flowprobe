import type { FormField, RequestSpec } from './types.ts'
import { emptyBody, kv } from './util.ts'

function tokenize(input: string): string[] {
  const s = input.replace(/[\\^`]\r?\n/g, ' ')
  const out: string[] = []
  let cur: string | null = null
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (/\s/.test(c)) {
      if (cur !== null) out.push(cur)
      cur = null
    } else if (c === "'" || (c === '$' && s[i + 1] === "'")) {
      const ansi = c === '$'
      if (ansi) i++
      cur ??= ''
      for (i++; i < s.length && s[i] !== "'"; i++) {
        if (ansi && s[i] === '\\') {
          i++
          cur += ({ n: '\n', t: '\t', r: '\r' } as Record<string, string>)[s[i]] ?? s[i]
        } else cur += s[i]
      }
      if (i >= s.length) throw new Error('The cURL command has an unclosed quote.')
    } else if (c === '"') {
      cur ??= ''
      for (i++; i < s.length && s[i] !== '"'; i++) {
        if (s[i] === '\\' && /["\\$`]/.test(s[i + 1] ?? '')) i++
        cur += s[i]
      }
      if (i >= s.length) throw new Error('The cURL command has an unclosed quote.')
    } else if (c === '\\' && i + 1 < s.length) cur = (cur ?? '') + s[++i]
    else cur = (cur ?? '') + c
  }
  if (cur !== null) out.push(cur)
  return out
}

const TAKES_VALUE = new Set(['-o', '--output', '-A', '--user-agent', '-e', '--referer', '-b', '--cookie', '-m', '--max-time', '--connect-timeout', '-x', '--proxy', '--cacert', '--cert', '--key', '-w', '--write-out', '-c', '--cookie-jar', '--retry', '--resolve'])

export function parseCurl(input: string): { name: string; request: RequestSpec } {
  const args = tokenize(input.trim())
  if (!/^curl(\.exe)?$/.test(args.shift() ?? '')) throw new Error('The command must start with "curl".')
  const headers: RequestSpec['headers'] = []
  const data: string[] = []
  const form: FormField[] = []
  let method = ''
  let url = ''
  let asQuery = false
  let json = false
  for (let i = 0; i < args.length; i++) {
    let a = args[i]
    let inline: string | undefined
    if (/^--[^=]+=/.test(a)) [a, inline] = [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)]
    else if (/^-[XHdFubAe]./.test(a)) [a, inline] = [a.slice(0, 2), a.slice(2)]
    const value = () => {
      const v = inline ?? args[++i]
      if (v === undefined) throw new Error(`The option ${a} needs a value.`)
      return v
    }
    if (a === '-X' || a === '--request') method = value().toUpperCase()
    else if (a === '-H' || a === '--header') {
      const h = value()
      const at = h.indexOf(':')
      if (at > 0) headers.push(kv(h.slice(0, at).trim(), h.slice(at + 1).trim()))
    } else if (['-d', '--data', '--data-raw', '--data-binary', '--data-ascii'].includes(a)) data.push(value())
    else if (a === '--json') { data.push(value()); json = true }
    else if (a === '--data-urlencode') {
      const v = value()
      const at = v.indexOf('=')
      data.push(at < 0 ? encodeURIComponent(v) : `${v.slice(0, at)}=${encodeURIComponent(v.slice(at + 1))}`)
    } else if (a === '-F' || a === '--form') {
      const v = value()
      const at = v.indexOf('=')
      const val = v.slice(at + 1)
      // A local file path cannot be read from here, so the file has to be chosen again.
      form.push(kv(v.slice(0, at), val.startsWith('@') ? '' : val))
    } else if (a === '-u' || a === '--user') headers.push(kv('Authorization', `Basic ${btoa(String.fromCharCode(...new TextEncoder().encode(value())))}`))
    else if (a === '-b' || a === '--cookie') headers.push(kv('Cookie', value()))
    else if (a === '-A' || a === '--user-agent') headers.push(kv('User-Agent', value()))
    else if (a === '-G' || a === '--get') asQuery = true
    else if (a === '-I' || a === '--head') method ||= 'HEAD'
    else if (a === '--url') url = value()
    else if (TAKES_VALUE.has(a)) value()
    else if (!a.startsWith('-') && !url) url = a
  }
  if (!url) throw new Error('The cURL command has no URL.')
  if (!/^(https?:|\{\{)/.test(url)) url = `http://${url}`
  const [path, qs = ''] = url.split('#')[0].split(/\?(.*)/s)
  const query = [...new URLSearchParams(asQuery ? [qs, ...data].filter(Boolean).join('&') : qs)].map(([k, v]) => kv(k, v))
  const body = emptyBody()
  if (form.length) Object.assign(body, { mode: 'form', fields: form })
  else if (data.length && !asQuery) {
    const raw = data.join('&')
    const type = headers.find((h) => h.key.toLowerCase() === 'content-type')?.value ?? ''
    if (json || /json/i.test(type) || (!type && /^\s*[[{]/.test(raw))) {
      let text = raw
      try { text = JSON.stringify(JSON.parse(raw), null, 2) } catch { /* Keep templates and invalid JSON as typed. */ }
      Object.assign(body, { mode: 'json', text })
    } else if (!type || /urlencoded/i.test(type)) Object.assign(body, { mode: 'urlencoded', fields: [...new URLSearchParams(raw)].map(([k, v]) => kv(k, v)) })
    else Object.assign(body, { mode: 'text', text: raw })
  }
  method ||= body.mode === 'none' ? 'GET' : 'POST'
  const label = path.replace(/^https?:\/\/[^/]+/, '').replace(/^\{\{[^}]+\}\}/, '') || '/'
  return { name: `${method} ${label}`, request: { method, url: path, query, headers, body } }
}
