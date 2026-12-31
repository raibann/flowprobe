import { readFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { McpServer } from '@modelcontextprotocol/server'
import * as z from 'zod'
import { formatGuide } from '../shared/agent.ts'
import { requireEnvironment } from '../shared/environments.ts'
import { runFlow } from '../shared/engine.ts'
import { exportFlow, importFlow } from '../shared/flowfile.ts'
import { allVariables, withFlows } from '../shared/flows.ts'
import { redactRun } from '../shared/rows.ts'
import { prepareRun } from '../shared/sync.ts'
import type { Flow, FlowInfo, RunResult, Variable } from '../shared/types.ts'
import { stepName } from '../shared/util.ts'
import { validateFlow } from '../shared/validate.ts'
import type { Store } from './db.ts'
import { send } from './send.ts'

/** Bodies are cut here, so one large response does not fill the agent's context. */
const MAX_BODY = 2000

const INSTRUCTIONS = `Flowprobe tests HTTP APIs with flows: requests that run in order, check responses, and pass values on.
To write a flow: call get_flow_format, write the flow, call validate_flow until there are no errors, then create_flow.
run_flow sends real requests, which can create, change or delete data. Run a flow only when the user asked for it.`

const COOKIE_PROBLEM = { removed: 'removed by the server', secure: 'refused, because it needs https', domain: 'refused, because it is for another host' }

const text = (value: unknown, isError = false) => ({ content: [{ type: 'text' as const, text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }], isError })

const flowName = z.string().describe('The name or id of the flow, from list_flows')
const flowInput = z.object({
  file: z.string().optional().describe('Absolute path of a flow file on this computer. Saves repeating a long file.'),
  flow: z.record(z.string(), z.unknown()).optional().describe('The flow file as an object, with "flowprobe", "name" and "doc"'),
})

function readFlow({ file, flow }: z.infer<typeof flowInput>): string {
  if (Boolean(file) === Boolean(flow)) throw new Error('Give either "file" or "flow".')
  if (!file) return JSON.stringify(flow)
  if (!isAbsolute(file)) throw new Error('"file" must be an absolute path.')
  return readFileSync(file, 'utf8')
}

function find(store: Store, name: string): Flow {
  const hits = store.flows().filter((f) => f.id === name || f.name === name)
  if (hits.length === 1) return hits[0]
  throw new Error(hits.length ? `Several flows are called "${name}". Use the id from list_flows.` : `No flow called "${name}". Use list_flows to see them.`)
}

const cut = (body?: string) => (body && body.length > MAX_BODY ? `${body.slice(0, MAX_BODY)}\n… cut, ${body.length} characters in total` : body)

const stepsOf = (r: RunResult) => r.steps.map((s) => ({
    name: stepName(s), iteration: s.iteration, status: s.status, durationMs: s.durationMs, detail: s.detail, error: s.error,
    failedChecks: s.checks?.filter((c) => !c.ok).map((c) => `${c.label} (got ${c.actual})`),
    saved: s.saved && Object.keys(s.saved),
    cookies: s.cookies?.map((c) => (c.problem ? { name: c.name, problem: COOKIE_PROBLEM[c.problem] } : { name: c.name })),
    request: s.request && { method: s.request.method, url: s.request.url, body: cut(s.request.body) },
    response: s.response && { status: s.response.status, body: s.response.base64 ? `(binary, ${s.response.size} bytes)` : cut(s.response.body) },
}))

/** `result` must already be redacted. */
const summary = (runId: string, flow: string, r: RunResult) => ({
  runId, flow, status: r.status, environment: r.environment, error: r.error, startedAt: r.startedAt, durationMs: r.durationMs,
  // A data file can have hundreds of rows, so only those that did not pass show their steps.
  ...(r.rows ? { rows: r.rows.map((x, i) => ({ row: i + 1, status: x.status, error: x.error, values: x.values, steps: x.status === 'passed' ? undefined : stepsOf(x) })) } : { steps: stepsOf(r) }),
})

/** `open` runs on each call, so a missing database is reported to the agent instead of stopping the server. */
export function mcpServer(open: () => Store, version: string): McpServer {
  const server = new McpServer({ name: 'flowprobe', version }, { instructions: INSTRUCTIONS })
  const readOnly = { readOnlyHint: true, openWorldHint: false }

  server.registerTool('list_flows', {
    title: 'List flows', description: 'Lists every flow with its id, name, folder and the status of its last run.', annotations: readOnly,
  }, async () => text(open().flowList().map(({ id, name, folder, lastRun }) => ({ id, name, folder, lastRun }))))

  server.registerTool('list_environments', {
    title: 'List environments', description: 'Lists the names of the environments, such as Staging. A run without one uses the default values of the variables.', annotations: readOnly,
  }, async () => text(open().environments().map((e) => e.name)))

  server.registerTool('get_flow', {
    title: 'Read a flow', description: 'Returns a flow in the flow file format, with the global variables it uses and the flows its blocks run. Values of secret variables are left out.', annotations: readOnly,
    inputSchema: z.object({ flow: flowName }),
  }, async ({ flow }) => {
    const store = open()
    const f = find(store, flow)
    return text(exportFlow({ ...f, doc: withFlows(f.doc, store.flow) }, store.collections(), store.globals(), store.environments()))
  })

  server.registerTool('get_flow_format', {
    title: 'Read the flow file format', description: 'Explains the flow file format, with an example. Read this before you write a flow.', annotations: readOnly,
  }, async () => text(formatGuide(readFileSync(join(import.meta.dirname, '..', 'docs', 'flow-file.md'), 'utf8'))))

  server.registerTool('validate_flow', {
    title: 'Check a flow file', description: 'Checks a flow for mistakes. Sends no requests and saves nothing. The flow is ready when "errors" is empty.', annotations: readOnly,
    inputSchema: flowInput,
  }, async (input) => {
    const file = readFlow(input)
    // A file can be checked before the app was ever started.
    let globals: Variable[] = []
    let here: FlowInfo[] = []
    try { [globals, here] = [open().globals(), open().flowList()] } catch {}
    return text(validateFlow(file, globals, here))
  })

  server.registerTool('create_flow', {
    title: 'Add a flow', description: 'Adds a flow to Flowprobe as a new collection, and the flows in "flows" that are not there yet. Existing flows are never changed. A flow with errors is refused.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: flowInput,
  }, async (input) => {
    const file = readFlow(input)
    const store = open()
    const { errors, warnings } = validateFlow(file, store.globals(), store.flowList())
    if (errors.length) return text({ errors, warnings }, true)
    const { id, name, added } = store.transaction(() => {
      const { flow, added } = store.addInnerFlows(importFlow(file))
      return { ...store.addImported(flow), added }
    })
    return text({ id, name, ...(added.length && { alsoAdded: added }), warnings, note: 'If Flowprobe is open in a browser, reload the page to see it.' })
  })

  server.registerTool('run_flow', {
    title: 'Run a flow', description: 'Runs a flow and returns the result of each step. This sends real requests, which can create, change or delete data in the API. Secrets are masked, and the run is saved in the history.',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    inputSchema: z.object({
      flow: flowName,
      environment: z.string().optional().describe('Name of the environment, from list_environments. Without it, the default values are used. Never pick one that the user did not name.'),
      variables: z.record(z.string(), z.string()).optional().describe('Values for this run only, such as {"baseUrl": "http://localhost:3000"}'),
    }),
  }, async ({ flow: name, variables: vars = {}, environment: envName }, ctx) => {
    const store = open()
    const flow = find(store, name)
    const environment = envName ? requireEnvironment(store.environments(), envName) : undefined
    const doc = prepareRun(flow.doc, { find: store.flow, collections: store.collections(), globals: store.globals(), environment: environment?.id })
    const result = await runFlow({ doc, send, vars, environment: environment?.name, signal: ctx.mcpReq.signal })
    const safe = redactRun(result, allVariables(doc), vars)
    return text(summary(store.saveRun(flow, safe, 'cli'), flow.name, safe))
  })

  server.registerTool('list_runs', {
    title: 'List runs', description: 'Lists the latest runs of a flow, newest first.', annotations: readOnly,
    inputSchema: z.object({ flow: flowName, limit: z.number().int().min(1).max(100).default(10) }),
  }, async ({ flow, limit }) => {
    const store = open()
    return text(store.runs(find(store, flow).id).slice(0, limit).map(({ id, status, environment, startedAt, durationMs, rows }) => ({ runId: id, status, rows: rows ?? undefined, environment: environment ?? undefined, startedAt, durationMs })))
  })

  server.registerTool('get_run', {
    title: 'Read a run', description: 'Returns the result of each step of an earlier run.', annotations: readOnly,
    inputSchema: z.object({ runId: z.string() }),
  }, async ({ runId }) => {
    const run = open().run(runId)
    if (!run) throw new Error(`No run with the id "${runId}". Use list_runs to see them.`)
    return text(summary(run.id, run.flowName, run.result))
  })

  return server
}
