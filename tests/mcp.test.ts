import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { openStore } from '../server/db.ts'

/* Starts the real server as an AI app does, with its own database and API. */
const root = join(import.meta.dirname, '..')
const dir = mkdtempSync(join(tmpdir(), 'fp-mcp-'))
const db = join(dir, 'test.db')
const guide = readFileSync(join(root, 'docs', 'flow-file.md'), 'utf8')
const example = JSON.parse(/```json\r?\n([\s\S]+?)```/.exec(guide)![1])
const seen: string[] = []
const clients: Client[] = []
let web: Server
let baseUrl: string
let client: Client

const connect = async (path: string) => {
  const c = new Client({ name: 'test', version: '1' })
  await c.connect(new StdioClientTransport({ command: process.execPath, args: [join(root, 'mcp.ts')], env: { ...process.env, FLOWPROBE_DB: path } as Record<string, string> }))
  clients.push(c)
  return c
}
const call = async (name: string, args: Record<string, unknown> = {}, on = client) => {
  const r = await on.callTool({ name, arguments: args })
  const text = (r.content as { text: string }[])[0].text
  return { failed: Boolean(r.isError), text, json: () => JSON.parse(text) }
}

beforeAll(async () => {
  web = createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`)
    const login = req.url === '/auth/login'
    res.writeHead(login ? 200 : 201, { 'content-type': 'application/json' }).end(JSON.stringify({ data: login ? { accessToken: 'token-12345' } : { id: 'o1', note: 'x'.repeat(5000) } }))
  })
  await new Promise<void>((done) => web.listen(0, '127.0.0.1', done))
  baseUrl = `http://127.0.0.1:${(web.address() as AddressInfo).port}`
  openStore(db).close()
  client = await connect(db)
})
afterAll(async () => {
  await Promise.all(clients.map((c) => c.close()))
  web.close()
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

test('says which tools only read and which send requests', async () => {
  const { tools } = await client.listTools()
  expect(tools.filter((t) => !t.annotations?.readOnlyHint).map((t) => [t.name, t.annotations?.destructiveHint])).toEqual([['create_flow', false], ['run_flow', true]])
  expect(tools.map((t) => t.name).sort()).toEqual(['create_flow', 'get_flow', 'get_flow_format', 'get_run', 'list_environments', 'list_flows', 'list_runs', 'run_flow', 'validate_flow'])
})

test('writes, runs and reads a flow without showing secrets', async () => {
  expect((await call('get_flow_format')).text).toContain('"flowprobe": 1')
  const file = join(dir, 'flow.json')
  writeFileSync(file, JSON.stringify(example))
  expect((await call('validate_flow', { file })).json().errors).toEqual([])
  const { id } = (await call('create_flow', { file })).json()
  expect(seen).toEqual([])

  const run = await call('run_flow', { flow: 'Create an order', variables: { baseUrl, password: 'hunter2-secret' } })
  expect(seen).toEqual(['POST /auth/login', 'POST /orders?notify=false'])
  expect(run.json()).toMatchObject({ status: 'passed', steps: [{ name: 'Log in', saved: ['accessToken'] }, { name: 'Create order', response: { status: 201 } }] })
  expect(run.text).not.toMatch(/hunter2|token-12345/)
  expect(run.text).toContain('characters in total')

  const [latest] = (await call('list_runs', { flow: id })).json()
  expect((await call('get_run', { runId: latest.runId })).json()).toEqual(run.json())
  expect((await call('list_flows')).json()).toEqual([{ id, name: 'Create an order', folder: '', lastRun: 'passed' }])
  // The values were for that run only.
  expect((await call('get_flow', { flow: id })).text).not.toMatch(/hunter2|127\.0\.0\.1/)
})

test('runs with the values of an environment, and refuses one that does not exist', async () => {
  const flow = structuredClone(example)
  flow.name = 'With environments'
  flow.doc.variables[0].values = { Staging: `${baseUrl}/staging` }
  await call('create_flow', { flow })
  expect((await call('list_environments')).json()).toEqual(['Staging'])
  seen.length = 0
  const run = (await call('run_flow', { flow: flow.name, environment: 'staging', variables: { password: 'hunter2-secret' } })).json()
  expect(run.environment).toBe('Staging')
  expect(seen).toEqual(['POST /staging/auth/login'])
  expect(await call('run_flow', { flow: flow.name, environment: 'Live' })).toMatchObject({ failed: true, text: expect.stringContaining('There is: Staging.') })
  expect(seen).toHaveLength(1)
})

test('adds a flow that runs another one, and later finds that one by its id', async () => {
  const inner = structuredClone(example)
  const block = (flowId: string) => ({ id: 'in', type: 'flow', position: { x: 200, y: 0 }, data: { kind: 'flow', name: 'Set up', flowId, inputs: [{ id: 'i', variable: 'password', value: 'hunter2-secret' }, { id: 'u', variable: 'baseUrl', value: baseUrl }], saves: [{ id: 's', variable: 'order', from: 'orderId' }] } })
  const outer = (name: string, flowId: string, flows?: object) => ({ flowprobe: 1, name, doc: { parallel: false, variables: [], nodes: [example.doc.nodes[0], block(flowId)], edges: [{ id: 'e', source: 'start', sourceHandle: 'out', target: 'in', targetHandle: 'in' }], ...(flows && { flows }) } })
  const made = (await call('create_flow', { flow: outer('Outer', 'login', { login: { name: 'Shared set up', doc: inner.doc } }) })).json()
  expect(made).toMatchObject({ name: 'Outer', alsoAdded: ['Shared set up'] })
  const run = await call('run_flow', { flow: 'Outer' })
  expect(run.json()).toMatchObject({ status: 'passed', steps: [{ name: 'Set up', saved: ['order'] }, { name: 'Set up › Log in' }, { name: 'Set up › Create order' }] })
  expect(run.text).not.toMatch(/hunter2/)
  const file = JSON.parse((await call('get_flow', { flow: 'Outer' })).text)
  const [id] = Object.keys(file.doc.flows)
  expect((await call('create_flow', { flow: { ...file, name: 'Outer again' } })).json().alsoAdded).toBeUndefined()
  // An agent can use a flow that is there without repeating it.
  expect((await call('validate_flow', { flow: outer('By id', id) })).json().errors).toEqual([])
  expect((await call('validate_flow', { flow: outer('By id', 'nope') })).json().errors).toEqual(['"Set up" runs the flow "nope", which is not in "flows".'])
})

test('refuses a broken flow and explains mistakes', async () => {
  const broken = structuredClone(example)
  broken.doc.edges[1].sourceHandle = 'done'
  const before = (await call('list_flows')).json().length
  expect(await call('create_flow', { flow: broken })).toMatchObject({ failed: true, text: expect.stringContaining('must be success or fail') })
  expect((await call('list_flows')).json()).toHaveLength(before)
  expect(await call('validate_flow')).toMatchObject({ failed: true, text: 'Give either "file" or "flow".' })
  expect(await call('run_flow', { flow: 'nope' })).toMatchObject({ failed: true, text: expect.stringContaining('No flow called "nope"') })
})

test('reports a missing database without creating one', async () => {
  const other = await connect(join(dir, 'missing.db'))
  expect(await call('list_flows', {}, other)).toMatchObject({ failed: true, text: expect.stringContaining('No database at') })
  expect((await call('validate_flow', { flow: example }, other)).failed).toBe(false)
})
