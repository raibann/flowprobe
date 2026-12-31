#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { parseArgs } from 'node:util'
import { openStore } from './server/db.ts'
import { send } from './server/send.ts'
import { environmentsIn, requireEnvironment, runVariables } from './shared/environments.ts'
import { runFlow } from './shared/engine.ts'
import { exportFlow, importFlow } from './shared/flowfile.ts'
import { redact } from './shared/redact.ts'
import { report, type ReportFormat } from './shared/report.ts'
import { withContracts } from './shared/sync.ts'
import type { Flow } from './shared/types.ts'
import { errorMessage } from './shared/util.ts'
import { validateFlow } from './shared/validate.ts'

const HELP = `Usage:
  flowprobe list
  flowprobe run <flow name or id> [options]
  flowprobe run --file <flow.json> [options]
  flowprobe export <flow name or id> <file.json>
  flowprobe validate <flow.json>    Check a flow file without sending anything

Options:
  --var name=value     Set a variable (repeatable). FLOWPROBE_VAR_<name> also works.
  --env <name>         Use the values of an environment, such as Staging.
  --report <file>      Write a report: .json, .html or .xml (JUnit). Repeatable.
  --db <file>          Use another database file.

Exit codes: 0 passed, 1 failed, 2 could not run.`

const ENV = 'FLOWPROBE_VAR_'
const FORMATS: Record<string, ReportFormat> = { '.json': 'json', '.html': 'html', '.xml': 'junit' }

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      var: { type: 'string', multiple: true, default: [] }, report: { type: 'string', multiple: true, default: [] },
      file: { type: 'string' }, env: { type: 'string' }, db: { type: 'string' }, help: { type: 'boolean', short: 'h' },
    },
  })
  const [command, name, out] = positionals
  if (values.help || !command) return console.log(HELP), values.help ? 0 : 2

  const openDb = () => {
    const path = values.db ?? process.env.FLOWPROBE_DB ?? join(import.meta.dirname, 'data', 'flowprobe.db')
    if (!existsSync(path)) throw new Error(`No database at ${path}. Start the app once, or use --file.`)
    return openStore(path)
  }
  const find = (flows: Flow[]) => {
    const hits = flows.filter((f) => f.id === name || f.name === name)
    if (hits.length === 1) return hits[0]
    throw new Error(hits.length ? `Several flows are called "${name}". Use the id from "flowprobe list".` : `No flow called "${name}".`)
  }

  if (command === 'list') {
    for (const f of openDb().flows()) console.log(`${f.id.padEnd(10)}${f.name}`)
    return 0
  }
  if (command === 'export') {
    if (!name || !out) throw new Error('Give a flow and a file to write.')
    const store = openDb()
    const flow = find(store.flows())
    writeFileSync(out, exportFlow({ ...flow, doc: withContracts(flow.doc, store.collections()) }, store.collections(), store.globals(), store.environments()))
    console.log(`Saved ${out}. Secret values were left out.`)
    return 0
  }
  if (command === 'validate') {
    if (!name) throw new Error('Give a flow file to check.')
    const { errors, warnings } = validateFlow(readFileSync(name, 'utf8'))
    for (const e of errors) console.log(`  ✗ ${e}`)
    for (const w of warnings) console.log(`  ! ${w}`)
    const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
    console.log(`${errors.length ? 'Not valid' : 'Valid'}: ${count(errors.length, 'error')}, ${count(warnings.length, 'warning')}`)
    return errors.length ? 1 : 0
  }
  if (command !== 'run' || (!name && !values.file)) return console.error(HELP), 2

  const vars: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (k.startsWith(ENV) && v !== undefined) vars[k.slice(ENV.length)] = v
  for (const pair of values.var) {
    const at = pair.indexOf('=')
    if (at < 1) throw new Error(`--var needs name=value, not "${pair}".`)
    vars[pair.slice(0, at)] = pair.slice(at + 1)
  }
  for (const f of values.report) if (!FORMATS[extname(f)]) throw new Error(`Cannot tell the report format of "${f}". Use .json, .html or .xml.`)

  const store = values.file ? undefined : openDb()
  const flow = store ? find(store.flows()) : importFlow(readFileSync(values.file!, 'utf8'))
  const environment = values.env === undefined ? undefined : requireEnvironment(store ? store.environments() : environmentsIn(flow.doc.variables), values.env)
  const doc = { ...(store ? withContracts(flow.doc, store.collections()) : flow.doc), variables: runVariables(flow.doc.variables, store?.globals() ?? [], environment?.id ?? '') }
  // Environment variable names are upper-cased on Windows, so match them loosely.
  for (const v of doc.variables) {
    const hit = Object.keys(vars).find((k) => k !== v.key && k.toLowerCase() === v.key.toLowerCase())
    if (hit && !(v.key in vars)) vars[v.key] = vars[hit]
  }

  const abort = new AbortController()
  process.once('SIGINT', () => abort.abort(new Error('Stopped')))
  console.log(environment ? `${flow.name} (${environment.name})` : flow.name)
  const result = await runFlow({
    doc, send, vars, environment: environment?.name, signal: abort.signal,
    emit: (e) => {
      if (e.type !== 'step' || e.step.status === 'running') return
      const s = e.step
      console.log(`  ${s.status === 'fail' ? '✗' : '✓'} ${s.name}${s.iteration ? ` [${s.iteration}]` : ''}  ${s.response ? `${s.response.status}  ` : ''}${s.durationMs} ms${s.detail ? `  ${s.detail}` : ''}`)
      if (s.error) console.log(`      ${s.error}`)
      for (const c of s.checks ?? []) if (!c.ok) console.log(`      ${c.label} (got ${c.actual})`)
    },
  })
  if (result.error) console.log(`  ${result.error}`)
  const failed = result.steps.filter((s) => s.status === 'fail').length
  console.log(`\n${result.status === 'passed' ? 'Passed' : result.status === 'failed' ? 'Failed' : 'Stopped'}: ${result.steps.length - failed} of ${result.steps.length} steps passed in ${result.durationMs} ms`)

  const safe = redact(result, doc.variables.map((v) => (v.key in vars ? { ...v, value: vars[v.key] } : v)))
  for (const f of values.report) writeFileSync(f, report(FORMATS[extname(f)], flow.name, safe))
  store?.saveRun(flow, safe, 'cli')
  return result.status === 'passed' ? 0 : 1
}

main().then((code) => { process.exitCode = code }, (e) => {
  console.error(errorMessage(e))
  process.exitCode = 2
})
