import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { send } from '../server/send.ts'
import { CookieJar } from '../shared/cookies.ts'
import { runFlow } from '../shared/engine.ts'
import { redact } from '../shared/redact.ts'
import type { FlowDoc, RequestData, Save } from '../shared/types.ts'
import { emptyRequest, kv, requestNode } from '../shared/util.ts'
import { validateFlow } from '../shared/validate.ts'

const sent = (jar: CookieJar, url: string, own: [string, string][] = []) => jar.apply(own, url).find(([k]) => k === 'Cookie')?.[1]
const jarWith = (line: string, url = 'https://api.example.com/auth/login') => { const jar = new CookieJar(); return { jar, change: jar.store([line], url)[0] } }

describe('cookie jar', () => {
  it('sends a cookie back to the host that set it, and to no other', () => {
    const { jar } = jarWith('sid=abc=1; Path=/; HttpOnly')
    expect(sent(jar, 'https://api.example.com/orders')).toBe('sid=abc=1')
    expect(sent(jar, 'https://api.example.com:8443/orders')).toBe('sid=abc=1')
    expect(sent(jar, 'https://www.api.example.com/')).toBeUndefined()
    expect(sent(jar, 'https://example.com/')).toBeUndefined()
  })
  it('shares one with a domain, but not with a host that only ends the same', () => {
    const { jar } = jarWith('sid=1; Domain=.Example.com; Path=/')
    expect(sent(jar, 'https://www.example.com/')).toBe('sid=1')
    expect(sent(jar, 'https://notexample.com/')).toBeUndefined()
  })
  it('refuses a domain of someone else, or a whole ending', () => {
    for (const domain of ['other.com', 'com', 'deep.api.example.com']) expect(jarWith(`sid=1; Domain=${domain}`).change).toEqual({ name: 'sid', problem: 'domain' })
  })
  it('follows the path, with the longest first', () => {
    const { jar } = jarWith('a=1')
    jar.store(['b=2; Path=/', 'c=3; Path=/auth/login'], 'https://api.example.com/auth/login')
    expect(sent(jar, 'https://api.example.com/auth/login')).toBe('c=3; a=1; b=2')
    expect(sent(jar, 'https://api.example.com/authors')).toBe('b=2')
  })
  it('needs https for a secure cookie, except on this computer', () => {
    expect(jarWith('sid=1; Secure', 'http://api.example.com/').change).toEqual({ name: 'sid', problem: 'secure' })
    expect(sent(jarWith('sid=1; Secure', 'http://localhost:3000/').jar, 'http://localhost:3000/a')).toBe('sid=1')
    const { jar } = jarWith('sid=1; Secure; Path=/')
    expect(sent(jar, 'http://api.example.com/')).toBeUndefined()
  })
  it('replaces and removes cookies, with Max-Age before Expires', () => {
    const { jar } = jarWith('sid=1; Path=/; Max-Age=60; Expires=Thu, 01 Jan 1970 00:00:00 GMT')
    expect(sent(jar, 'https://api.example.com/')).toBe('sid=1')
    jar.store(['sid=2; Path=/'], 'https://api.example.com/')
    expect(sent(jar, 'https://api.example.com/')).toBe('sid=2')
    expect(jar.store(['sid=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT'], 'https://api.example.com/')).toEqual([{ name: 'sid', problem: 'removed' }])
    expect(jar.all()).toEqual([])
  })
  it('lets a header written by hand win for the same name', () => {
    const { jar } = jarWith('sid=kept; Path=/')
    jar.store(['theme=dark; Path=/'], 'https://api.example.com/')
    expect(jar.apply([['cookie', 'sid=mine'], ['X', '1']], 'https://api.example.com/')).toEqual([['X', '1'], ['Cookie', 'sid=mine; theme=dark']])
  })
  it('gives a decoded value to save, also for another path', () => {
    const { jar } = jarWith('XSRF-TOKEN=ab%3D%3D; Path=/refresh')
    expect(jar.value('XSRF-TOKEN', 'https://api.example.com/auth/login')).toBe('ab==')
    expect(jar.value('other', 'https://api.example.com/')).toBeUndefined()
  })
  it('ignores broken cookies it is given to start with', () => {
    expect(new CookieJar([null, { name: 'a' }, 5]).all()).toEqual([])
    expect(new CookieJar('x').all()).toEqual([])
  })
})

describe('cookies in a flow', () => {
  const SID = 'session-0123456789abcdef'
  const seen: string[] = []
  const servers: Server[] = []
  let [base, other] = ['', '']
  const listen = async (handler: (req: IncomingMessage, res: ServerResponse) => void) => {
    const s = createServer(handler)
    servers.push(s)
    await new Promise<void>((done) => s.listen(0, '127.0.0.1', done))
    return `http://127.0.0.1:${(s.address() as AddressInfo).port}`
  }
  beforeAll(async () => {
    other = await listen((req, res) => res.end(JSON.stringify({ auth: req.headers.authorization ?? null, cookie: req.headers.cookie ?? null })))
    base = await listen(async (req, res) => {
      let body = ''
      for await (const c of req) body += c
      seen.push(`${req.method} ${req.url} ${req.headers['content-type'] ?? '-'} ${body.length}`)
      const cookie = req.headers.cookie ?? ''
      const inside = cookie.includes(`sid=${SID}`)
      // A form login: the cookie comes with the redirect, not with the page it leads to.
      if (req.url === '/login') return res.writeHead(302, { location: '/me', 'set-cookie': [`sid=${SID}; Path=/; HttpOnly`, 'XSRF-TOKEN=tok%3D%3D; Path=/'] }).end()
      if (req.url === '/me') return res.writeHead(inside ? 200 : 401, { 'content-type': 'application/json' }).end(JSON.stringify({ inside, echo: cookie }))
      if (req.url === '/save') return res.writeHead(inside && req.headers['x-xsrf-token'] === 'tok==' ? 200 : 403).end()
      if (req.url === '/logout') return res.writeHead(200, { 'set-cookie': 'sid=; Path=/; Max-Age=0' }).end()
      if (req.url === '/keep') return res.writeHead(307, { location: '/echo' }).end()
      if (req.url === '/echo') return res.end(body)
      if (req.url === '/away') return res.writeHead(302, { location: other }).end()
      if (req.url === '/loop') return res.writeHead(302, { location: '/loop' }).end()
      if (req.url === '/odd') return res.writeHead(302, { location: 'ftp://x/y' }).end()
      res.writeHead(404).end()
    })
  })
  afterAll(() => servers.forEach((s) => s.close()))

  const block = (path: string, extra: Partial<RequestData> = {}, request = {}) => requestNode(path, { ...emptyRequest(), url: `${base}${path}`, ...request }, extra)
  const chain = (...blocks: RequestData[]): FlowDoc => ({
    nodes: [{ id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { kind: 'start' } }, ...blocks.map((data, i) => ({ id: `n${i}`, type: data.kind, position: { x: 0, y: 0 }, data }))],
    edges: blocks.flatMap((_, i) => (i ? ['success', 'fail'] : ['out']).map((port) => ({ id: `${port}${i}`, source: i ? `n${i - 1}` : 'start', sourceHandle: port, target: `n${i}`, targetHandle: 'in' }))),
    variables: [], parallel: false,
  })
  const login = () => block('/login', { saves: [{ id: 's', variable: 'csrf', source: 'cookie', path: 'XSRF-TOKEN' } satisfies Save] }, { method: 'POST', body: { mode: 'json', text: '{"a":1}', fields: [] } })
  const statuses = (r: Awaited<ReturnType<typeof runFlow>>) => r.steps.map((s) => s.response?.status)

  it('logs in through a redirect, sends a CSRF token back, and logs out', async () => {
    seen.length = 0
    const save = block('/save', {}, { method: 'POST', headers: [kv('X-XSRF-TOKEN', '{{csrf}}')] })
    const r = await runFlow({ doc: chain(login(), block('/me'), save, block('/logout'), block('/me')), send })
    expect(statuses(r)).toEqual([200, 200, 200, 200, 401])
    expect(seen.slice(0, 2)).toEqual(['POST /login application/json 7', 'GET /me - 0'])
    expect(r.variables.csrf).toBe('tok==')
    expect(r.steps[0].cookies).toEqual([{ name: 'sid', value: SID }, { name: 'XSRF-TOKEN', value: 'tok%3D%3D' }])
    expect(r.steps[1].request?.headers).toEqual([['Cookie', `sid=${SID}; XSRF-TOKEN=tok%3D%3D`]])
    expect(r.steps[3].cookies).toEqual([{ name: 'sid', problem: 'removed' }])
    expect(r.cookies?.map((c) => c.name)).toEqual(['XSRF-TOKEN'])
  })
  it('starts every run without cookies, unless it is given some', async () => {
    const first = await runFlow({ doc: chain(login()), send })
    expect(statuses(await runFlow({ doc: chain(block('/me')), send }))).toEqual([401])
    expect(statuses(await runFlow({ doc: chain(block('/me')), send, only: 'n0', cookies: first.cookies }))).toEqual([200])
  })
  it('keeps a block with cookies turned off out of the session', async () => {
    const r = await runFlow({ doc: chain(login(), block('/me', { skipCookies: true }), block('/logout', { skipCookies: true }), block('/me')), send })
    expect(statuses(r)).toEqual([200, 401, 200, 200])
    expect(r.steps[2].cookies).toBeUndefined()
    // Its own redirect still works.
    expect(statuses(await runFlow({ doc: chain(block('/login', { skipCookies: true }), block('/me')), send }))).toEqual([200, 401])
  })
  it('fails when the cookie to save is not there', async () => {
    const r = await runFlow({ doc: chain(block('/echo', { saves: [{ id: 's', variable: 'x', source: 'cookie', path: 'nope' }] })), send })
    expect(r.steps[0].error).toBe('Could not save "x": there is no cookie "nope".')
  })
  it('follows redirects as fetch does', async () => {
    const kept = await runFlow({ doc: chain(block('/keep', {}, { method: 'POST', body: { mode: 'text', text: 'hello', fields: [] } })), send })
    expect(kept.steps[0].response?.body).toBe('hello')
    const away = await runFlow({ doc: chain(block('/away', {}, { headers: [kv('Authorization', 'Bearer x'), kv('Cookie', 'mine=1')] })), send })
    expect(JSON.parse(away.steps[0].response!.body)).toEqual({ auth: null, cookie: null })
    expect((await runFlow({ doc: chain(block('/loop')), send })).steps[0].error).toBe('The server redirects more than 20 times.')
    expect((await runFlow({ doc: chain(block('/odd')), send })).steps[0].error).toContain('ftp:')
  })
  it('hides cookies in a stored result, also where a body repeats them', async () => {
    const r = await runFlow({ doc: chain(login(), block('/me')), send })
    expect(r.steps[1].response?.body).toContain(SID)
    const safe = redact(r, [])
    expect(JSON.stringify(safe)).not.toContain(SID)
    expect(safe).not.toHaveProperty('cookies')
    expect(safe.steps[0].cookies?.map((c) => c.name)).toEqual(['sid', 'XSRF-TOKEN'])
  })
  it('checks the new fields of a flow file', () => {
    const file = (extra: object) => JSON.stringify({ flowprobe: 1, name: 'x', doc: chain(block('/me', extra as Partial<RequestData>)) })
    expect(validateFlow(file({ skipCookies: true, saves: [{ id: 's', variable: 'a', source: 'cookie', path: 'sid' }] })).errors).toEqual([])
    expect(validateFlow(file({ skipCookies: 'yes' })).errors[0]).toContain('skipCookies must be a boolean')
    expect(validateFlow(file({ saves: [{ id: 's', variable: 'a', source: 'cookie', path: '' }] })).errors[0]).toContain('needs its name')
  })
})
