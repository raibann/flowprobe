import { createReadStream, existsSync, statSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { extname, join, normalize, sep } from 'node:path'
import { runFlow } from '../shared/engine.ts'
import { exportFlow, importFlow } from '../shared/flowfile.ts'
import { editLibrary, keepEdits, type LibraryEdit } from '../shared/library.ts'
import { parseOpenApi } from '../shared/openapi.ts'
import { parsePostman } from '../shared/postman.ts'
import { redact } from '../shared/redact.ts'
import { report, type ReportFormat } from '../shared/report.ts'
import { previewSync, syncFlow } from '../shared/sync.ts'
import type { Flow, RunEvent } from '../shared/types.ts'
import { errorMessage, folderPath, startDoc, uid } from '../shared/util.ts'
import { openStore } from './db.ts'
import { demoFlow, demoSpec, handleDemo } from './demo.ts'
import { send } from './send.ts'

const root = join(import.meta.dirname, '..')
const dev = process.argv.includes('--dev')
const port = Number(process.env.PORT || 4455)
const origin = `http://127.0.0.1:${port}`
const store = openStore(process.env.FLOWPROBE_DB || join(root, 'data', 'flowprobe.db'))
const MAX_BODY = 50 * 1024 * 1024

class HttpError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

if (store.firstStart() && !store.flows().length && !store.collections().length) {
  const spec = parseOpenApi(JSON.stringify(demoSpec(origin, false)))
  const id = uid()
  store.create(demoFlow(id, spec, origin), spec, `${origin}/demo/openapi.json`, '', id)
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const c of req) {
    size += c.length
    if (size > MAX_BODY) throw new HttpError(413, 'That is larger than the 50 MB limit.')
    chunks.push(c)
  }
  return Buffer.concat(chunks)
}

/** This server can reach the local network, so other websites must not be able to use it. */
function guard(req: IncomingMessage) {
  const host = req.headers.host ?? ''
  if (!/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host)) throw new HttpError(403, 'Open Flowprobe through localhost.')
  if (req.headers.origin && req.headers.origin !== `http://${host}`) throw new HttpError(403, 'Requests from other sites are not allowed.')
  if (req.method !== 'GET' && !req.headers['content-type']?.startsWith('application/json')) throw new HttpError(415, 'Send JSON.')
}

type ImportInput = { kind: 'openapi' | 'postman'; text?: string; url?: string; collectionId?: string }

async function loadImport(input: ImportInput) {
  const old = input.collectionId ? store.collection(input.collectionId) : undefined
  if (input.collectionId && !old) throw new HttpError(404, 'That collection no longer exists.')
  let text = input.text
  if (text === undefined) {
    if (!input.url || !/^https?:\/\//.test(input.url)) throw new HttpError(400, 'Enter a URL that starts with http:// or https://.')
    const res = await send({ method: 'GET', url: input.url, headers: [['Accept', 'application/json, application/yaml, */*']], timeoutMs: 20_000 }, new AbortController().signal)
      .catch((e) => { throw new HttpError(422, `Could not load the spec: ${errorMessage(e)}`) })
    if (res.status >= 400) throw new HttpError(422, `The spec URL answered with status ${res.status}.`)
    text = res.base64 ? Buffer.from(res.base64, 'base64').toString('utf8') : res.body
  }
  try {
    return { old, text, next: input.kind === 'postman' ? parsePostman(text) : parseOpenApi(text, input.url) }
  } catch (e) {
    throw new HttpError(422, errorMessage(e))
  }
}

function checkFlow(f: Partial<Flow>): Flow {
  const d = f?.doc
  if (!f?.id || typeof f.name !== 'string' || !Array.isArray(d?.nodes) || !Array.isArray(d.edges) || !Array.isArray(d.variables)) throw new HttpError(400, 'The flow is incomplete.')
  if (!f.name.trim()) throw new HttpError(400, 'Give the flow a name.')
  return { id: f.id, name: f.name.trim(), doc: d }
}

async function api(req: IncomingMessage, res: ServerResponse, url: URL) {
  guard(req)
  const [, , area, id, action] = url.pathname.split('/')
  const route = `${req.method} ${area}${id ? '/:id' : ''}${action ? `/${action}` : ''}`
  const reply = (data: unknown) => void res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(data))
  const download = (name: string, type: string, text: string) =>
    void res.writeHead(200, { 'content-type': `${type}; charset=utf-8`, 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}` }).end(text)
  const body = async () => {
    try { return JSON.parse((await readBody(req)).toString() || '{}') } catch (e) { throw e instanceof HttpError ? e : new HttpError(400, 'The request is not valid JSON.') }
  }
  const need = <T>(v: T | undefined): T => {
    if (v === undefined) throw new HttpError(404, 'Not found. It may have been deleted.')
    return v
  }

  switch (route) {
    case 'GET state':
      return reply({ flows: store.flowList(), collections: store.collections() })
    case 'GET flows/:id': return reply(need(store.flow(id)))
    case 'PUT flows/:id': {
      const flow = checkFlow({ ...(await body()), id })
      need(store.flow(id))
      return store.saveFlow(flow), reply({ ok: true })
    }
    case 'PATCH flows/:id': {
      const { name, folder } = await body()
      need(store.flow(id))
      store.patchFlow(id, { name: typeof name === 'string' && name.trim() ? name.trim() : undefined, folder: typeof folder === 'string' ? folderPath(folder) : undefined })
      return reply({ ok: true })
    }
    case 'POST flows/:id/duplicate': return reply(need(store.duplicate(id)))
    case 'DELETE flows/:id': return store.remove(id), reply({ ok: true })
    case 'GET flows/:id/export': {
      const f = need(store.flow(id))
      return download(`${f.name.replace(/[\\/:*?"<>|]/g, '-')}.json`, 'application/json', exportFlow(f))
    }
    case 'GET flows/:id/runs': return reply(store.runs(id))
    case 'DELETE flows/:id/runs': return store.deleteRuns(id), reply({ ok: true })
    case 'POST flow-import': {
      const { text } = await body()
      let flow: Flow
      try { flow = importFlow(String(text)) } catch (e) { throw new HttpError(422, errorMessage(e)) }
      return reply(store.create(flow))
    }
    case 'POST flows/:id/run': {
      const { only, vars } = (await body()) as { only?: string; vars?: Record<string, unknown> }
      const flow = need(store.flow(id))
      const abort = new AbortController()
      res.on('close', () => abort.abort(new Error('Stopped')))
      res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' })
      const write = (e: RunEvent) => { if (!res.destroyed) res.write(`${JSON.stringify(e)}\n`) }
      const result = await runFlow({ doc: flow.doc, send, emit: write, signal: abort.signal, only, vars })
      // The flow may have been deleted while it was running.
      const runId = !only && store.flow(id) ? store.saveRun(flow, redact(result, flow.doc.variables), 'app') : undefined
      write({ type: 'end', result: { ...result, steps: [] }, runId })
      return void res.end()
    }
    case 'GET runs/:id': return reply(need(store.run(id)))
    case 'GET runs/:id/report': {
      const run = need(store.run(id))
      const format = url.searchParams.get('format') as ReportFormat
      const kinds = { json: ['application/json', 'json'], junit: ['application/xml', 'xml'], html: ['text/html', 'html'] }
      if (!Object.hasOwn(kinds, format)) throw new HttpError(400, 'Choose json, junit or html.')
      return download(`run-${run.id}.${kinds[format][1]}`, kinds[format][0], report(format, run.flowName, run.result))
    }
    case 'POST collections/:id': {
      const edit = (await body()) as LibraryEdit
      const c = need(store.collection(id))
      const { id: _, sourceUrl, updatedAt: __, ...content } = editLibrary(c, edit)
      return store.saveCollection(content, sourceUrl, id), reply({ ok: true })
    }
    case 'POST import/:id': {
      const input = (await body()) as ImportInput
      const { old, text, next: spec } = await loadImport(input)
      const next = keepEdits(old, spec)
      if (id === 'preview') return reply({ preview: previewSync(old, next, store.flows()), text })
      if (id !== 'apply') break
      if (!old) return reply({ flowId: store.create({ id: uid(), name: next.name, doc: startDoc() }, next, input.url || null).id, updatedFlows: [] })
      const updated = store.transaction(() => {
        store.saveCollection(next, input.url || old.sourceUrl, old.id)
        const flows = store.flows().map((f) => syncFlow(f, old.id, { ...next, ops: [...next.ops, ...(next.deleted ?? [])] })).filter((f) => f !== undefined)
        for (const f of flows) store.saveFlow(f)
        return flows.map((f) => f.id)
      })
      return reply({ updatedFlows: updated })
    }
    case 'POST flows': {
      const { name } = await body()
      const flow = checkFlow({ id: uid(), name: String(name ?? ''), doc: startDoc() })
      return reply(store.create(flow))
    }
  }
  throw new HttpError(404, 'Unknown address.')
}

const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.woff': 'font/woff', '.svg': 'image/svg+xml' }

function serveStatic(res: ServerResponse, url: URL) {
  const dist = join(root, 'dist')
  let file = normalize(join(dist, decodeURIComponent(url.pathname)))
  if (!file.startsWith(dist + sep) || !existsSync(file) || !statSync(file).isFile()) file = join(dist, 'index.html')
  if (!existsSync(file)) return void res.writeHead(503).end('The app is not built yet. Run "npm start".')
  res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' })
  createReadStream(file).pipe(res)
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', origin)
    if (url.pathname.startsWith('/demo/')) return handleDemo(req, res, url, await readBody(req), origin)
    if (url.pathname.startsWith('/api/')) return await api(req, res, url)
    if (vite) return vite.middlewares(req, res)
    serveStatic(res, url)
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500
    if (status === 500) console.error(e)
    if (res.headersSent) return void res.end()
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify({ error: errorMessage(e) }))
  }
})
const vite = dev ? await (await import('vite')).createServer({ root, appType: 'spa', server: { middlewareMode: true, hmr: { server } } }) : undefined

server.on('error', (e: NodeJS.ErrnoException) => {
  console.error(e.code === 'EADDRINUSE' ? `Port ${port} is already in use. Set another one with the PORT environment variable.` : e)
  process.exit(1)
})
// Only a container needs another HOST. There, the published port decides who can connect.
server.listen(port, process.env.HOST || '127.0.0.1', () => console.log(`Flowprobe is running at ${origin}`))

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    store.close()
    process.exit(0)
  })
}
