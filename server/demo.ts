import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Check, Flow, FlowEdge, FlowNode, ImportedCollection, Save } from '../shared/types.ts'
import { requestNode, uid } from '../shared/util.ts'

/** A small in-memory event API, so the example flow works without any setup. */
const users = { 'admin@example.com': 'demo-password' }
const tokens = new Set<string>()
const refresh = new Set<string>()
const files = new Map<string, { type: string; bytes: Buffer }>()
const events = new Map<string, any>()
const shares = new Map<string, string>()
const tickets = new Map<string, { id: string; code: string; eventId: string; name: string; scanned: boolean }>()

const str = { type: 'string' }
const json = (properties: object, required?: string[]) => ({ required: true, content: { 'application/json': { schema: { type: 'object', properties, required } } } })
const answer = (schema: object) => ({ description: 'OK', content: { 'application/json': { schema } } })
const obj = (properties: object, required = Object.keys(properties)) => ({ type: 'object', properties, required })
/** Most answers of this API are inside `data`. */
const data = (schema: object, status = 200) => ({ responses: { [status]: answer(obj({ data: schema })), default: { $ref: '#/components/responses/Error' } } })
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` })
const op = (operationId: string, summary: string, tag: string, extra: object = {}) => ({ operationId, summary, tags: [tag], responses: { 200: { description: 'OK' } }, ...extra })
const path = (name: string) => ({ name, in: 'path', required: true, schema: str })
const open = { security: [] }

/** Version 2 differs on purpose, to show what a sync preview looks like. */
export function demoSpec(origin: string, v2: boolean) {
  const eventBody = { title: { ...str, example: 'Team meeting' }, startsAt: { ...str, format: 'date-time' }, fileKeyId: { ...str, example: '' }, ...(v2 ? { location: { ...str, example: 'Room 4' } } : {}) }
  return {
    openapi: '3.0.3', info: { title: 'Demo Event API', version: v2 ? '2.0.0' : '1.0.0' }, servers: [{ url: `${origin}/demo` }],
    components: {
      securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } },
      responses: { Error: { ...answer(obj({ error: str })), description: 'Error' } },
      schemas: {
        Tokens: obj({ accessToken: str, refreshToken: str }),
        Event: obj({ id: str, ...eventBody }, ['id', 'title']),
        Ticket: obj({ id: str, code: str, eventId: str, name: str, scanned: { type: 'boolean' } }),
      },
    }, security: [{ bearer: [] }],
    paths: {
      '/health': { get: op('health', 'Check API and database health', 'System', { ...open, responses: { 200: answer(obj({ status: str, database: str })) } }) },
      '/auth/login': { post: op('login', 'User login', 'Auth', { ...open, ...data(ref('Tokens')), requestBody: json({ email: { ...str, example: '{{adminEmail}}' }, password: { ...str, example: '{{adminPassword}}' } }) }) },
      '/auth/refresh': { post: op('refresh', 'Exchange a refresh token for a new token pair', 'Auth', { ...open, ...data(ref('Tokens')), requestBody: json({ refreshToken: { ...str, example: '{{refreshToken}}' } }) }) },
      '/files': { post: op('upload', 'Upload a file', 'Files', { ...data(obj({ fileKeyId: str }), 201), requestBody: { content: { 'multipart/form-data': { schema: { type: 'object', properties: { file: { ...str, format: 'binary' } } } } } } }) },
      ...(v2 ? {} : { '/files/{fileKeyId}/preview': { get: op('preview', 'Preview a file', 'Files', { ...open, parameters: [path('fileKeyId')] }) } }),
      '/events': {
        get: op('listEvents', 'List all events', 'Events', { ...data({ type: 'array', items: ref('Event') }), ...(v2 ? { parameters: [{ name: 'status', in: 'query', schema: { ...str, default: 'upcoming' } }] } : {}) }),
        post: op('createEvent', 'Create a new event', 'Events', { ...data(ref('Event'), 201), requestBody: json(eventBody) }),
      },
      '/events/{eventId}': {
        parameters: [path('eventId')],
        get: op('getEvent', 'Get event by ID', 'Events', data(ref('Event'))),
        put: op('updateEvent', 'Update event', 'Events', { ...data(ref('Event')), requestBody: json(eventBody) }),
        ...(v2 ? { delete: op('deleteEvent', 'Delete event', 'Events', data(obj({ deleted: { type: 'boolean' } }))) } : {}),
      },
      '/events/{eventId}/participants': { get: op('participants', 'Get participants by event ID', 'Events', { ...data({ type: 'array', items: ref('Ticket') }), parameters: [path('eventId')] }) },
      '/events/{eventId}/share': { post: op('share', 'Create a new share link for an event', 'Sharing', { ...data(obj({ shareToken: str }), 201), parameters: [path('eventId')] }) },
      '/share/{shareToken}': { get: op('getShare', 'Get event by share link (public)', 'Sharing', { ...open, ...data(ref('Event')), parameters: [path('shareToken')] }) },
      '/share/{shareToken}/register': { post: op('register', 'Public register participant', 'Sharing', { ...open, ...data(obj({ ticketId: str }), 201), parameters: [path('shareToken')], requestBody: json({ name: { ...str, example: 'Sam Lee' }, email: { ...str, format: 'email' } }) }) },
      '/tickets/{ticketId}': { get: op('ticket', 'Get QR code by ID', 'Tickets', { ...open, ...data(ref('Ticket')), parameters: [path('ticketId')] }) },
      '/tickets/scan': { post: op('scan', 'Scan a QR code', 'Tickets', { ...data(ref('Ticket')), requestBody: json({ code: { ...str, example: '{{ticketCode}}' } }) }) },
    },
  }
}

export function handleDemo(req: IncomingMessage, res: ServerResponse, url: URL, raw: Buffer, origin: string) {
  const reply = (status: number, data: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(data))
  }
  const parts = url.pathname.split('/').slice(2)
  const route = `${req.method} ${parts.join('/')}`
  if (route === 'GET openapi.json') return reply(200, demoSpec(origin, url.searchParams.get('version') === '2'))
  if (route === 'GET health') return reply(200, { status: 'ok', database: 'ok' })

  let body: any = {}
  if (raw.length && /json/.test(req.headers['content-type'] ?? '')) {
    try { body = JSON.parse(raw.toString()) } catch { return reply(400, { error: 'Invalid JSON' }) }
  }
  const issue = () => {
    const pair = { accessToken: `at_${uid()}${uid()}`, refreshToken: `rt_${uid()}${uid()}` }
    tokens.add(pair.accessToken)
    refresh.add(pair.refreshToken)
    return reply(200, { data: pair })
  }
  if (route === 'POST auth/login') return Object.hasOwn(users, body.email) && users[body.email as keyof typeof users] === body.password ? issue() : reply(401, { error: 'Wrong email or password' })
  if (route === 'POST auth/refresh') return refresh.delete(body.refreshToken) ? issue() : reply(401, { error: 'Invalid refresh token' })
  if (parts[0] === 'files' && parts[2] === 'preview' && req.method === 'GET') {
    const f = files.get(parts[1])
    return f ? void res.writeHead(200, { 'content-type': f.type }).end(f.bytes) : reply(404, { error: 'File not found' })
  }
  if (parts[0] === 'share') {
    const event = events.get(shares.get(parts[1]) ?? '')
    if (!event) return reply(404, { error: 'Share link not found' })
    if (req.method === 'GET' && parts.length === 2) return reply(200, { data: event })
    if (req.method === 'POST' && parts[2] === 'register') {
      if (!body.name) return reply(422, { error: 'name is required' })
      const t = { id: uid(), code: `QR-${uid()}`, eventId: event.id, name: body.name, scanned: false }
      tickets.set(t.id, t)
      return reply(201, { data: { ticketId: t.id } })
    }
  }
  if (req.method === 'GET' && parts[0] === 'tickets' && parts.length === 2) {
    const t = tickets.get(parts[1])
    return t ? reply(200, { data: t }) : reply(404, { error: 'Ticket not found' })
  }

  if (!tokens.has((req.headers.authorization ?? '').replace('Bearer ', ''))) return reply(401, { error: 'Missing or invalid access token' })
  if (route === 'POST files') {
    // Enough multipart parsing for one file: the bytes between the first part's headers and the next boundary.
    const boundary = req.headers['content-type']?.match(/boundary=(.+)$/)?.[1]
    const start = raw.indexOf('\r\n\r\n')
    const end = boundary ? raw.lastIndexOf(`\r\n--${boundary}`) : -1
    const head = raw.subarray(0, Math.max(start, 0)).toString()
    if (start < 0 || end < start || !head.includes('filename=')) return reply(400, { error: 'Send a file in the "file" field' })
    const id = uid()
    const type = head.match(/content-type: ([\w./+-]+)/i)?.[1] ?? 'application/octet-stream'
    files.set(id, { type: /^image\/(png|jpeg|gif|webp)$/.test(type) ? type : 'text/plain', bytes: raw.subarray(start + 4, end) })
    return reply(201, { data: { fileKeyId: id } })
  }
  if (route === 'GET events') return reply(200, { data: [...events.values()] })
  if (route === 'POST events') {
    if (!body.title) return reply(422, { error: 'title is required' })
    const e = { ...body, id: uid() }
    events.set(e.id, e)
    return reply(201, { data: e })
  }
  if (route === 'POST tickets/scan') {
    const t = [...tickets.values()].find((x) => x.code === body.code)
    if (!t) return reply(404, { error: 'Unknown code' })
    if (t.scanned) return reply(409, { error: 'Already scanned' })
    t.scanned = true
    return reply(200, { data: t })
  }
  const event = parts[0] === 'events' ? events.get(parts[1]) : undefined
  if (!event) return reply(404, { error: 'Not found' })
  if (parts.length === 2 && req.method === 'GET') return reply(200, { data: event })
  if (parts.length === 2 && req.method === 'PUT') return reply(200, { data: Object.assign(event, body, { id: event.id }) })
  if (parts.length === 2 && req.method === 'DELETE') return events.delete(event.id), reply(200, { data: { deleted: true } })
  if (parts[2] === 'participants') return reply(200, { data: [...tickets.values()].filter((t) => t.eventId === event.id) })
  if (parts[2] === 'share' && req.method === 'POST') {
    const token = uid()
    shares.set(token, event.id)
    return reply(201, { data: { shareToken: token } })
  }
  return reply(404, { error: 'Not found' })
}

const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z/C/HgAGgwJ/lK3Q6wAAAABJRU5ErkJggg=='

export function demoFlow(collectionId: string, c: ImportedCollection, origin: string): Flow {
  const save = (variable: string, path: string): Save => ({ id: uid(), variable, source: 'body', path })
  const check = (source: Check['source'], path: string, op: Check['op'], value = ''): Check => ({ id: uid(), source, path, op, value })
  const nodes: FlowNode[] = [{ id: 'start', type: 'start', position: { x: 0, y: 420 }, data: { kind: 'start' } }]
  const edges: FlowEdge[] = []
  const row = (y: number, items: [string, Save[], Check[]?][]) => {
    let prev = 'start'
    items.forEach(([opKey, saves, checks = []], i) => {
      const op = c.ops.find((o) => o.opKey === opKey)!
      const request = structuredClone(op.request)
      if (opKey === 'upload') request.body.fields[0].file = { name: 'pixel.png', type: 'image/png', base64: PIXEL }
      nodes.push({ id: opKey, type: 'request', position: { x: 260 + i * 290, y }, data: requestNode(op.name, request, { saves, checks, ref: { collectionId, opKey }, base: op.request }) })
      edges.push({ id: `${prev}-${opKey}`, source: prev, sourceHandle: prev === 'start' ? 'out' : 'success', target: opKey, targetHandle: 'in' })
      prev = opKey
    })
  }
  const pair = [save('accessToken', 'data.accessToken'), save('refreshToken', 'data.refreshToken')]
  row(0, [
    ['health', [], [check('status', '', 'eq', '200'), check('body', 'database', 'eq', 'ok')]],
    ['login', pair],
    ['refresh', pair],
    ['createEvent', [save('eventId', 'data.id')], [check('status', '', 'eq', '201')]],
    ['listEvents', []],
    ['getEvent', [], [check('body', 'data.id', 'eq', '{{eventId}}')]],
    ['updateEvent', []],
    ['participants', []],
  ])
  row(320, [['upload', [save('fileKeyId', 'data.fileKeyId')]], ['preview', []]])
  row(640, [
    ['share', [save('shareToken', 'data.shareToken')]],
    ['getShare', []],
    ['register', [save('ticketId', 'data.ticketId')]],
    ['ticket', [save('ticketCode', 'data.code')]],
    ['scan', [], [check('body', 'data.scanned', 'eq', 'true')]],
  ])
  const create = nodes.find((n) => n.id === 'createEvent')!.data
  const update = nodes.find((n) => n.id === 'updateEvent')!.data
  if (create.kind === 'request') create.request.body.text = JSON.stringify({ title: 'Team meeting', startsAt: '2026-01-01T09:00:00Z' }, null, 2)
  if (update.kind === 'request') update.request.body.text = JSON.stringify({ title: 'Team meeting (moved)' }, null, 2)
  const variable = (key: string, value: string, secret = false) => ({ id: uid(), key, value, secret })
  return {
    id: 'demo', name: 'Demo: event registration',
    doc: { nodes, edges, parallel: false, variables: [variable('baseUrl', `${origin}/demo`), variable('adminEmail', 'admin@example.com'), variable('adminPassword', 'demo-password', true)] },
  }
}
