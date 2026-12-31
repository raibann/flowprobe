import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { openStore } from '../server/db.ts'
import { exportFlow } from '../shared/flowfile.ts'
import { withFlows } from '../shared/flows.ts'
import type { Flow } from '../shared/types.ts'
import { emptyRequest, requestNode, startDoc } from '../shared/util.ts'

const cli = join(import.meta.dirname, '..', 'cli.ts')
const dir = mkdtempSync(join(tmpdir(), 'flowprobe-cli-'))
const db = join(dir, 'test.db')
const at = (name: string) => join(dir, name)
let server: Server
let base = ''
let [open, most, requests] = [0, 0, 0]

const run = (...args: string[]) => new Promise<{ code: number; out: string; err: string }>((done) => {
  const env = { ...process.env, FLOWPROBE_DB: db, FLOWPROBE_VAR_BASEURL: base }
  const child = execFile(process.execPath, [cli, ...args], { env }, (_, out, err) => done({ code: child.exitCode ?? -1, out, err }))
})
const flow = (name: string, path: string): Flow => {
  const doc = startDoc()
  doc.nodes.push({ id: 'a', type: 'request', position: { x: 200, y: 0 }, data: requestNode(`call ${path}`, { ...emptyRequest(), url: `{{baseUrl}}${path}` }) })
  doc.edges.push({ id: 'e', source: 'start', sourceHandle: 'out', target: 'a', targetHandle: 'in' })
  doc.variables.push({ id: 'v', key: 'baseUrl', value: 'http://unset.invalid', secret: false, values: { Staging: base } })
  return { id: name, name, doc }
}

beforeAll(async () => {
  server = createServer((req, res) => {
    requests++
    most = Math.max(most, ++open)
    setTimeout(() => { open--; res.writeHead(req.url === '/bad' ? 500 : 200).end('{}') }, 150)
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  mkdirSync(at('flows'))
  mkdirSync(at('empty'))
  writeFileSync(at('flows/1.json'), exportFlow(flow('One', '/one'), [], [], [{ id: 'Staging', name: 'Staging' }]))
  writeFileSync(at('flows/2.json'), exportFlow(flow('Two', '/two')))
  writeFileSync(at('flows/notes.txt'), 'not a flow')
  writeFileSync(at('bad.json'), exportFlow(flow('Bad <flow>', '/bad')))
  writeFileSync(at('broken.json'), '{')
  const store = openStore(db)
  store.create(flow('One', '/one'))
  store.create(flow('Two', '/two'))
  store.create({ id: 'x', name: 'Only requests', doc: startDoc() })
  store.close()
})
afterAll(() => {
  server.close()
  rmSync(dir, { recursive: true, force: true })
})
beforeEach(() => { [open, most, requests] = [0, 0, 0] })

describe('running several flows', { timeout: 20_000 }, () => {
  it('runs a folder and more files side by side, with one result and one report', async () => {
    const r = await run('run', '--file', at('flows'), at('bad.json'), '--report', at('all.xml'), '--report', at('all.json'), '--report', at('all.html'))
    expect(r.code).toBe(1)
    expect(most).toBeGreaterThan(1)
    expect(r.out).toMatch(/✓ One\n✓ Two\n✗ Bad <flow>\n\nFailed: 2 of 3 flows passed in \d+ ms/)
    const xml = readFileSync(at('all.xml'), 'utf8')
    expect(xml.match(/<testsuite name="[^"]*"/g)).toEqual(['<testsuite name="One"', '<testsuite name="Two"', '<testsuite name="Bad &#60;flow&#62;"'])
    expect(xml.match(/<testsuites>/g)).toHaveLength(1)
    expect(xml.match(/<failure /g)).toHaveLength(1)
    const json = JSON.parse(readFileSync(at('all.json'), 'utf8'))
    expect([json.status, json.flows.map((f: { flow: string; status: string }) => `${f.flow} ${f.status}`)]).toEqual(['failed', ['One passed', 'Two passed', 'Bad <flow> failed']])
    expect(readFileSync(at('all.html'), 'utf8')).toContain('<h1>2 of 3 flows passed</h1>')
  })
  it('runs one after the other with --jobs 1', async () => {
    const r = await run('run', '--file', at('flows'), '--jobs', '1')
    expect([r.code, most, requests]).toEqual([0, 1, 2])
  })
  it('runs flows of the database by name, each once, or all that can run', async () => {
    const named = await run('run', 'One', 'Two', 'One')
    expect([named.code, requests]).toEqual([0, 2])
    const all = await run('run', '--all', '--env', 'Staging')
    // This environment only exists in files, so nothing may be sent.
    expect([all.code, requests]).toEqual([2, 2])
    const ok = await run('run', '--all')
    expect([ok.code, requests]).toEqual([0, 4])
    expect(ok.out).toContain('Skipped Only requests: nothing is connected to Start.')
    const store = openStore(db)
    expect(store.flowList().map((f) => store.runs(f.id).length).sort()).toEqual([0, 2, 2])
    store.close()
  })
  it('runs a flow once for each row of a data file', async () => {
    writeFileSync(at('rows.csv'), 'baseUrl,emial\n{{unset}},a\n' + base + ',b\n')
    const r = await run('run', 'One', '--data', at('rows.csv'), '--report', at('rows.xml'))
    expect([r.code, requests]).toEqual([1, 1])
    expect(r.out).toMatch(/^One\nRow 1 of 2\n[^]*Row 2 of 2\n[^]*\nFailed: 1 of 2 rows passed in \d+ ms\n$/)
    expect(r.err).toContain('No flow uses these columns: emial.')
    expect(readFileSync(at('rows.xml'), 'utf8').match(/<testsuite name="[^"]*"/g)).toEqual(['<testsuite name="One [row 1]"', '<testsuite name="One [row 2]"'])
    const both = await run('run', '--file', at('flows'), '--data', at('rows.csv'))
    expect([both.code, both.out]).toEqual([1, expect.stringMatching(/✗ One\n✗ Two\n\nFailed: 0 of 2 flows passed/)])
  })
  it('runs a flow inside another one, from the database and from a file', async () => {
    const outer = flow('Outer', '/outer')
    outer.doc.variables = []
    outer.doc.nodes[1] = { id: 'a', type: 'flow', position: { x: 200, y: 0 }, data: { kind: 'flow', name: 'Shared part', flowId: 'inner', inputs: [], saves: [] } }
    const inner = flow('inner', '/{{who}}')
    const store = openStore(at('inner.db'))
    store.create(outer)
    store.create(inner)
    store.close()
    writeFileSync(at('outer.json'), exportFlow({ ...outer, doc: withFlows(outer.doc, () => inner) }, [], [], [{ id: 'Staging', name: 'Staging' }]))
    writeFileSync(at('who.csv'), 'who,typo\nann,1\nbob,2\n')
    for (const from of [['Outer', '--db', at('inner.db')], ['--file', at('outer.json'), '--env', 'Staging']]) {
      const r = await run('run', ...from, '--data', at('who.csv'), '--report', at('outer.json.xml'))
      expect([r.code, r.err]).toEqual([0, expect.stringContaining('No flow uses these columns: typo.')])
      expect(r.out).toMatch(/✓ Shared part › call \/\{\{who\}\}  200/)
      expect(readFileSync(at('outer.json.xml'), 'utf8')).toContain('name="Shared part › call /{{who}}"')
    }
    expect(requests).toBe(4)
    // Without the column nothing sets it, and the file says so before a run.
    const bad = await run('validate', at('outer.json'))
    expect([bad.code, bad.out]).toEqual([1, expect.stringContaining('In the flow "inner": "call /{{who}}" uses {{who}}')])
  })
  it('sends nothing when any flow cannot be used', async () => {
    const broken = await run('run', '--file', at('flows'), at('broken.json'))
    expect([broken.code, broken.err]).toEqual([2, expect.stringContaining('broken.json: The flow file is not valid JSON')])
    for (const args of [['One', 'Nope'], ['--file', at('empty')], ['--file', at('missing.json')], ['--all', 'One'], ['--all', '--file', at('flows')], ['One', '--jobs', '0'], ['One', '--data', at('missing.csv')], ['One', '--data', at('flows/notes.txt')], []]) {
      expect([args, (await run('run', ...args)).code]).toEqual([args, 2])
    }
    expect(requests).toBe(0)
  })
  it('keeps the output and the report of a single flow as they were', async () => {
    const r = await run('run', '--file', at('flows/1.json'), '--env', 'Staging', '--report', at('one.json'))
    expect(r.out).toMatch(/^One \(Staging\)\n  ✓ call \/one  200  \d+ ms\n\nPassed: 1 of 1 steps passed in \d+ ms\n$/)
    expect(JSON.parse(readFileSync(at('one.json'), 'utf8'))).toMatchObject({ flow: 'One', status: 'passed', environment: 'Staging', steps: [{ name: 'call /one' }] })
  })
})
