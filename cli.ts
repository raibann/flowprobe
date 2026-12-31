#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { parseArgs } from 'node:util'
import { openStore } from './server/db.ts'
import { send } from './server/send.ts'
import { environmentsIn, requireEnvironment } from './shared/environments.ts'
import { runFlow, type RunOptions } from './shared/engine.ts'
import { exportFlow, importFlow } from './shared/flowfile.ts'
import { allDocs, allVariables, withFlows } from './shared/flows.ts'
import { overall, reportAll, type FlowRun, type ReportFormat } from './shared/report.ts'
import { readRows, redactRun, runRows, unusedColumns } from './shared/rows.ts'
import { prepareRun, withContracts } from './shared/sync.ts'
import type { Environment, Flow, FlowDoc, RunResult, RunStatus } from './shared/types.ts'
import { errorMessage, stepName } from './shared/util.ts'
import { validateFlow } from './shared/validate.ts'

const HELP = `Usage:
  flowprobe list
  flowprobe run <flow name or id>... [options]
  flowprobe run --all [options]
  flowprobe run --file <flow.json or folder>... [options]
  flowprobe export <flow name or id> <file.json>
  flowprobe validate <flow.json>    Check a flow file without sending anything

Options:
  --var name=value     Set a variable (repeatable). FLOWPROBE_VAR_<name> also works.
  --env <name>         Use the values of an environment, such as Staging.
  --data <file>        Run each flow once for every row of a .csv or .json file. The
                       columns set the variables with the same names.
  --report <file>      Write a report: .json, .html or .xml (JUnit). Repeatable.
                       Several flows share one report.
  --jobs <number>      How many flows run at the same time. 5 if not set.
  --db <file>          Use another database file.

Exit codes: 0 passed, 1 failed, 2 could not run. With several flows or rows, 0 means that all passed.`

const ENV = 'FLOWPROBE_VAR_'
const MAX_JOBS = 20
const WORD: Record<RunStatus, string> = { passed: 'Passed', failed: 'Failed', stopped: 'Stopped' }
const FORMATS: Record<string, ReportFormat> = { '.json': 'json', '.html': 'html', '.xml': 'junit' }

/** Takes the flow files out of folders. */
const filesIn = (paths: string[]) => paths.flatMap((path) => {
  if (!existsSync(path)) throw new Error(`No file or folder at ${path}.`)
  if (!statSync(path).isDirectory()) return [path]
  const files = readdirSync(path).filter((f) => f.endsWith('.json')).sort().map((f) => join(path, f))
  if (!files.length) throw new Error(`No .json files in ${path}.`)
  return files
})
const readFlow = (path: string): Flow => {
  try { return importFlow(readFileSync(path, 'utf8')) } catch (e) { throw new Error(`${path}: ${errorMessage(e)}`) }
}
const dataFrom = (path: string) => {
  try { return readRows(path, readFileSync(path, 'utf8')) } catch (e) { throw new Error(`${path}: ${errorMessage(e)}`) }
}
/** Leaves out collections that only hold requests, because their empty flow can never pass. */
const connected = (flows: Flow[]) => flows.filter((f) => {
  const start = f.doc.nodes.find((n) => n.type === 'start')?.id
  const ok = f.doc.edges.some((e) => e.source === start)
  if (!ok) console.log(`Skipped ${f.name}: nothing is connected to Start.`)
  return ok
})

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      var: { type: 'string', multiple: true, default: [] }, report: { type: 'string', multiple: true, default: [] },
      file: { type: 'string', multiple: true, default: [] }, all: { type: 'boolean', default: false }, jobs: { type: 'string', default: '5' }, data: { type: 'string' }, env: { type: 'string' }, db: { type: 'string' }, help: { type: 'boolean', short: 'h' },
    },
  })
  const [command, ...names] = positionals
  const [name, out] = names
  if (values.help || !command) return console.log(HELP), values.help ? 0 : 2

  const openDb = () => {
    const path = values.db ?? process.env.FLOWPROBE_DB ?? join(import.meta.dirname, 'data', 'flowprobe.db')
    if (!existsSync(path)) throw new Error(`No database at ${path}. Start the app once, or use --file.`)
    return openStore(path)
  }
  const find = (flows: Flow[], wanted: string) => {
    const hits = flows.filter((f) => f.id === wanted || f.name === wanted)
    if (hits.length === 1) return hits[0]
    throw new Error(hits.length ? `Several flows are called "${wanted}". Use the id from "flowprobe list".` : `No flow called "${wanted}".`)
  }

  if (command === 'list') {
    for (const f of openDb().flows()) console.log(`${f.id.padEnd(10)}${f.name}`)
    return 0
  }
  if (command === 'export') {
    if (!name || !out) throw new Error('Give a flow and a file to write.')
    const store = openDb()
    const flow = find(store.flows(), name)
    const collections = store.collections()
    const prepare = (d: FlowDoc) => withContracts(d, collections)
    writeFileSync(out, exportFlow({ ...flow, doc: withFlows(prepare(flow.doc), store.flow, prepare) }, collections, store.globals(), store.environments()))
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
  if (command !== 'run' || (!names.length && !values.file.length && !values.all)) return console.error(HELP), 2

  const vars: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (k.startsWith(ENV) && v !== undefined) vars[k.slice(ENV.length)] = v
  for (const pair of values.var) {
    const at = pair.indexOf('=')
    if (at < 1) throw new Error(`--var needs name=value, not "${pair}".`)
    vars[pair.slice(0, at)] = pair.slice(at + 1)
  }
  for (const f of values.report) if (!FORMATS[extname(f)]) throw new Error(`Cannot tell the report format of "${f}". Use .json, .html or .xml.`)
  const jobs = Number(values.jobs)
  if (!(Number.isInteger(jobs) && jobs >= 1 && jobs <= MAX_JOBS)) throw new Error(`--jobs must be a whole number from 1 to ${MAX_JOBS}.`)

  // Everything is read and checked first, so a wrong name stops the command before anything is sent.
  const store = values.file.length ? undefined : openDb()
  if (values.all && (names.length || !store)) throw new Error('Use --all without flow names or files.')
  // A shell turns "--file flows/*.json" into one file for the option and more names after it.
  const flows = !store ? filesIn([...values.file, ...names]).map(readFlow) : values.all ? connected(store.flows()) : [...new Map(names.map((x) => find(store.flows(), x)).map((f) => [f.id, f])).values()]
  if (!flows.length) throw new Error('There is no flow to run.')
  const rows = values.data === undefined ? undefined : dataFrom(values.data)
  if (rows) {
    const docs = flows.flatMap((f) => allDocs(store ? withFlows(f.doc, store.flow) : f.doc))
    const unused = unusedColumns(rows, [...docs, { nodes: [], variables: store?.globals() ?? [] }])
    if (unused.length) console.error(`No flow uses these columns: ${unused.join(', ')}.`)
  }
  const ready = flows.map((flow) => {
    const list = store ? store.environments() : environmentsIn(allVariables(flow.doc))
    let environment: Environment | undefined
    try { environment = values.env === undefined ? undefined : requireEnvironment(list, values.env) } catch (e) { throw flows.length > 1 && !store ? new Error(`${flow.name}: ${errorMessage(e)}`) : e }
    const doc = prepareRun(flow.doc, { find: store?.flow, collections: store?.collections(), globals: store?.globals(), environment: environment?.id })
    // Environment variable names are upper-cased on Windows, so match them loosely.
    const mine = { ...vars }
    for (const v of allVariables(doc)) {
      const hit = Object.keys(vars).find((k) => k !== v.key && k.toLowerCase() === v.key.toLowerCase())
      if (hit && !(v.key in vars)) mine[v.key] = vars[hit]
    }
    return { flow, doc, environment, vars: mine }
  })

  const abort = new AbortController()
  process.once('SIGINT', () => abort.abort(new Error('Stopped')))
  const single = ready.length === 1
  const runOne = async ({ flow, doc, environment, vars: mine }: (typeof ready)[number]): Promise<FlowRun> => {
    // Lines of flows that run side by side would mix, so each flow is printed when it ends.
    const lines: string[] = []
    const print = (line: string) => void (single ? console.log(line) : lines.push(line))
    print(environment ? `${flow.name} (${environment.name})` : flow.name)
    const end = (r: RunResult) => {
      if (r.error) print(`  ${r.error}`)
      const failed = r.steps.filter((s) => s.status === 'fail').length
      print(`\n${WORD[r.status]}: ${r.steps.length - failed} of ${r.steps.length} steps passed in ${r.durationMs} ms${single && !rows ? '' : '\n'}`)
    }
    const options: RunOptions = {
      doc, send, vars: mine, environment: environment?.name, signal: abort.signal,
      emit: (e) => {
        if (e.type === 'row') end(e.row)
        if (e.type !== 'step' || e.step.status === 'running') return
        const s = e.step
        print(`  ${s.status === 'fail' ? '✗' : '✓'} ${stepName(s)}${s.iteration ? ` [${s.iteration}]` : ''}  ${s.response ? `${s.response.status}  ` : ''}${s.durationMs} ms${s.detail ? `  ${s.detail}` : ''}`)
        if (s.error) print(`      ${s.error}`)
        for (const c of s.checks ?? []) if (!c.ok) print(`      ${c.label} (got ${c.actual})`)
      },
    }
    const result = rows ? await runRows({ ...options, rows, begin: (i) => print(`Row ${i + 1} of ${rows.length}`) }) : await runFlow(options)
    if (result.rows) print(`${WORD[result.status]}: ${result.rows.filter((r) => r.status === 'passed').length} of ${result.rows.length} rows passed in ${result.durationMs} ms${single ? '' : '\n'}`)
    else end(result)
    if (!single) console.log(lines.join('\n'))
    const safe = redactRun(result, allVariables(doc), mine)
    // A flow that never began, because the command was stopped, does not belong in the history.
    if (result.steps.length || result.error || result.rows?.some((r) => r.steps.length || r.error)) store?.saveRun(flow, safe, 'cli')
    return { flow: flow.name, result: safe }
  }

  const begun = performance.now()
  const runs: FlowRun[] = []
  let next = 0
  await Promise.all(Array.from({ length: Math.min(jobs, ready.length) }, async () => {
    for (let i = next++; i < ready.length; i = next++) runs[i] = await runOne(ready[i])
  }))
  const durationMs = Math.round(performance.now() - begun)
  const status = overall(runs)
  if (!single) {
    for (const r of runs) console.log(`${r.result.status === 'passed' ? '✓' : '✗'} ${r.flow}${r.result.status === 'stopped' ? '  stopped' : ''}`)
    console.log(`\n${WORD[status]}: ${runs.filter((r) => r.result.status === 'passed').length} of ${runs.length} flows passed in ${durationMs} ms`)
  }
  for (const f of values.report) writeFileSync(f, reportAll(FORMATS[extname(f)], runs, single ? undefined : durationMs))
  return status === 'passed' ? 0 : 1
}

main().then((code) => { process.exitCode = code }, (e) => {
  console.error(errorMessage(e))
  process.exitCode = 2
})
