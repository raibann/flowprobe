import { createReadStream, existsSync, statSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { extname, join, normalize, sep } from 'node:path'
import type { Cookie } from '../shared/cookies.ts'
import { environmentProblem } from '../shared/environments.ts'
import { runFlow } from '../shared/engine.ts'
import { checkRows, redactRun, runRows } from '../shared/rows.ts'
import { exportFlow, importFlow, replaceFlow } from '../shared/flowfile.ts'
import { allVariables, circleProblem, flowLinks, withFlows } from '../shared/flows.ts'
import { editLibrary, findTwin, keepEdits, relink, replacedBySpec, type LibraryEdit } from '../shared/library.ts'
import { parseOpenApi } from '../shared/openapi.ts'
import { parsePostman } from '../shared/postman.ts'
import { report, type ReportFormat } from '../shared/report.ts'
import { prepareRun, previewSync, syncFlow, withContracts } from '../shared/sync.ts'
import type { Environment, Flow, FlowDoc, Row, RunEvent, Variable } from '../shared/types.ts'
import { errorMessage, folderPath, startDoc, uid } from '../shared/util.ts'
import { validateFlow } from '../shared/validate.ts'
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

function checkVariables(list: unknown): Variable[] {
  const ok = (v: Partial<Variable> | null) => typeof v?.id === 'string' && typeof v.key === 'string' && typeof v.value === 'string' && typeof v.secret === 'boolean'
    && (v.values === undefined || (typeof v.values === 'object' && v.values !== null && Object.values(v.values).every((x) => typeof x === 'string')))
  if (!Array.isArray(list) || !list.every(ok)) throw new HttpError(400, 'The variables are incomplete.')
  return list.map(({ id, key, value, secret, values }) => ({ id, key, value, secret, ...(values && { values }) }))
}

function checkEnvironments(list: unknown): Environment[] {
  if (!Array.isArray(list) || !list.every((e) => typeof e?.id === 'string' && e.id && typeof e.name === 'string')) throw new HttpError(400, 'The environments are incomplete.')
  const problem = environmentProblem(list)
  if (problem) throw new HttpError(400, problem === 'empty' ? 'Give every environment a name.' : 'Two environments have the same name.')
  return list.map(({ id, name }) => ({ id, name: name.trim() }))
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
      return reply({ flows: store.flowList(), collections: store.collections().map(({ schemas: _, ...c }) => c), globals: store.globals(), environments: store.environments() })
    case 'PUT globals': return store.saveGlobals(checkVariables((await body()).variables)), reply({ ok: true })
    case 'PUT environments': {
      const list = checkEnvironments((await body()).environments)
      store.saveEnvironments(list)
      return reply(list)
    }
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
      const collections = store.collections()
      const prepare = (d: FlowDoc) => withContracts(d, collections)
      const doc = withFlows(prepare(f.doc), store.flow, prepare)
      const circle = circleProblem(doc)
      if (circle) throw new HttpError(422, circle)
      return download(`${f.name.replace(/[\\/:*?"<>|]/g, '-')}.json`, 'application/json', exportFlow({ ...f, doc }, collections, store.globals(), store.environments()))
    }
    case 'GET flows/:id/links': return reply(flowLinks(id, store.flows(), store.globals(), url.searchParams.get('environment') ?? ''))
    case 'GET flows/:id/runs': return reply(store.runs(id))
    case 'GET flows/:id/responses': return reply(store.responses(id))
    case 'DELETE flows/:id/runs': return store.deleteRuns(id), reply({ ok: true })
    case 'POST flow-import': {
      const { text, collectionId } = await body()
      const { broken, errors } = validateFlow(String(text), store.globals(), store.flowList())
      if (broken) throw new HttpError(422, errors[0])
      const file = importFlow(String(text))
      if (!collectionId) return reply(store.transaction(() => store.addImported(store.addInnerFlows(file).flow)))
      const { id: into, sourceUrl, updatedAt: _, ...old } = need(store.collection(String(collectionId)))
      const current = need(store.flow(need(store.flowList().find((f) => f.collectionId === into)).id))
      return reply(store.transaction(() => {
        const given = store.adoptEnvironments(store.addInnerFlows(file).flow)
        const { flow, ops, schemas } = replaceFlow(current, { ...old, id: into, sourceUrl, updatedAt: '' }, given)
        store.saveCollection({ ...old, ops, schemas }, sourceUrl, into)
        store.saveFlow(flow)
        // The file may run a flow that is here and runs this one.
        const circle = circleProblem(withFlows(flow.doc, store.flow))
        if (circle) throw new HttpError(422, circle)
        return flow
      }))
    }
    // Takes the file itself, so an agent in another project can check its work.
    case 'POST flow-validate': return reply(validateFlow((await readBody(req)).toString(), store.globals(), store.flowList()))
    case 'POST flows/:id/run': {
      const { only, vars, cookies, environment: envId = '', rows } = (await body()) as { only?: string; vars?: Record<string, unknown>; cookies?: Cookie[]; environment?: string; rows?: Row[] }
      if (rows) try { checkRows(rows) } catch (e) { throw new HttpError(400, errorMessage(e)) }
      const flow = need(store.flow(id))
      const environment = store.environments().find((e) => e.id === envId)
      // Falling back to the default values here could send requests to the wrong server.
      if (envId && !environment) throw new HttpError(404, 'That environment no longer exists. Reload the page and choose another one.')
      const doc = prepareRun(flow.doc, { find: store.flow, collections: store.collections(), globals: store.globals(), environment: envId })
      const abort = new AbortController()
      res.on('close', () => abort.abort(new Error('Stopped')))
      res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' })
      const write = (e: RunEvent) => { if (!res.destroyed) res.write(`${JSON.stringify(e)}\n`) }
      const options = { doc, send, emit: write, signal: abort.signal, vars, environment: environment?.name }
      const result = rows ? await runRows({ ...options, rows }) : await runFlow({ ...options, only, cookies })
      // The flow may have been deleted while it was running.
      let runId: string | undefined
      if (store.flow(id)) {
        const safe = redactRun(result, allVariables(doc), vars)
        if (only) store.keepResponses(flow, safe)
        else runId = store.saveRun(flow, safe, 'app')
      }
      write({ type: 'end', result: { ...result, steps: [], rows: undefined }, runId })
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
      const replaced = replacedBySpec(old, spec)
      if (id === 'preview') {
        const twin = old ? undefined : findTwin(next.ops.map((o) => o.request), { url: input.url }, store.collections(), store.flowList())
        const before = old && { ...old, ops: old.ops.filter((o) => !replaced.has(o.opKey)) }
        return reply({ preview: previewSync(before, next, store.flows()), text, twin: twin?.collection.id })
      }
      if (id !== 'apply') break
      if (!old) return reply({ flowId: store.create({ id: uid(), name: store.freeName(next.name), doc: startDoc() }, next, input.url || null).id, updatedFlows: [] })
      const updated = store.transaction(() => {
        store.saveCollection(next, input.url || old.sourceUrl, old.id)
        const flows = store.flows().flatMap((f) => {
          const linked = replaced.size ? relink(f, old.id, replaced) : f
          const synced = syncFlow(linked, old.id, { ...next, ops: [...next.ops, ...(next.deleted ?? [])] }) ?? linked
          return synced !== linked || JSON.stringify(linked) !== JSON.stringify(f) ? [synced] : []
        })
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
// The default loader writes a file on each start, which would make `node --watch` restart without end.
const vite = dev ? await (await import('vite')).createServer({ root, configLoader: 'native', appType: 'spa', server: { middlewareMode: true, hmr: { server } } }) : undefined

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
