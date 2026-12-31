import { runFlow, type RunOptions } from './engine.ts'
import { redact } from './redact.ts'
import { overall } from './report.ts'
import { splitName, usedVariables } from './template.ts'
import type { FlowDoc, Row, RowResult, RunEvent, RunResult, Variable } from './types.ts'

/* A data file gives a flow different values for each run. Every row is one run, and its columns are variables. */

export const MAX_ROWS = 500

export function checkRows(list: unknown): Row[] {
  if (!Array.isArray(list) || !list.every((r) => r && typeof r === 'object' && !Array.isArray(r))) throw new Error('The data must be a list of objects, such as [{"email": "ann@example.com"}].')
  if (!list.length) throw new Error('The data file has no rows.')
  if (list.length > MAX_ROWS) throw new Error(`The data file has ${list.length} rows. Up to ${MAX_ROWS} can run at once.`)
  return list
}

/** Reads a .csv or .json file. The name decides which of them it is. */
export function readRows(name: string, content: string): Row[] {
  const text = content.replace(/^\uFEFF/, '')
  // Bytes that are not UTF-8 become this character, and would be sent like that.
  if (text.includes('\uFFFD')) throw new Error('Some letters cannot be read. Save the file as UTF-8.')
  if (/\.csv$/i.test(name)) return checkRows(fromCsv(text))
  if (!/\.json$/i.test(name)) throw new Error('Use a .csv or .json file for the data.')
  let list: unknown
  try {
    list = JSON.parse(text, (key, v) => {
      if (Number.isInteger(v) && !Number.isSafeInteger(v)) throw new RangeError(`The number in "${key}" is too long to be read exactly. Put it in quotes.`)
      return v
    })
  } catch (e) { throw e instanceof RangeError ? e : new Error('The data file is not valid JSON.') }
  return checkRows(list)
}

function fromCsv(text: string): Row[] {
  const [head, ...lines] = cells(text)
  if (!head) return []
  const names = head.map((x) => x.trim())
  names.forEach((name, i) => {
    if (!name) throw new Error(`Column ${i + 1} has no name in the first line.`)
    if (names.indexOf(name) !== i) throw new Error(`Two columns are called "${name}".`)
  })
  return lines.map((line, i) => {
    if (line.length !== names.length) throw new Error(`Row ${i + 1} has ${line.length} values, but there are ${names.length} columns. Put quotes around a value that contains a comma.`)
    return Object.fromEntries(names.map((name, at) => [name, line[at]]))
  })
}

/** Spreadsheets in many countries write semicolons instead of commas, so the first line decides. */
function separator(text: string): string {
  const first = text.replace(/"(?:[^"]|"")*"/g, '').trimStart().split(/\r?\n/, 1)[0]
  const count = (c: string) => first.split(c).length
  return [',', ';', '\t'].reduce((best, c) => (count(c) > count(best) ? c : best))
}

function cells(text: string): string[][] {
  const by = separator(text)
  const lines: string[][] = []
  let line: string[] = []
  let cell = ''
  let quoted = false
  let inside = false
  const endCell = () => { line.push(cell); cell = ''; quoted = false }
  const endLine = () => {
    // An empty line is no row.
    const blank = !line.length && !cell && !quoted
    endCell()
    if (!blank) lines.push(line)
    line = []
  }
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (inside) {
      if (c !== '"') cell += c
      else if (text[i + 1] === '"') { cell += c; i++ }
      else inside = false
    } else if (c === '"' && !cell && !quoted) inside = quoted = true
    else if (c === by) endCell()
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      endLine()
    } else cell += c
  }
  if (inside) throw new Error('A quote is opened in the data file, but never closed.')
  endLine()
  return lines
}

export const columnsOf = (rows: Row[]) => [...new Set(rows.flatMap((r) => Object.keys(r)))]

/** Columns that no block uses. Often the name is misspelled. */
export function unusedColumns(rows: Row[], docs: Pick<FlowDoc, 'nodes' | 'variables'>[]): string[] {
  const used = new Set(docs.flatMap((d) => [
    ...d.nodes.flatMap((n) => usedVariables(n.data)),
    ...d.variables.flatMap((v) => [v.value, ...Object.values(v.values ?? {})]).flatMap((ms) => usedVariables({ kind: 'delay', name: '', ms })),
  ]))
  return columnsOf(rows).filter((c) => !used.has(splitName(c)[0]))
}

/** Runs the flow for one row after the other. A failed row does not stop the ones after it. */
export async function runRows({ rows, begin, emit = () => {}, vars, ...options }: Omit<RunOptions, 'emit'> & { rows: Row[]; begin?: (index: number) => void; emit?: (e: RunEvent) => void }): Promise<RunResult> {
  const startedAt = new Date().toISOString()
  const t0 = performance.now()
  const results: RowResult[] = []
  for (const [i, values] of rows.entries()) {
    begin?.(i)
    const row = { ...(await runFlow({ ...options, emit, vars: { ...vars, ...values } })), values }
    results.push(row)
    emit({ type: 'row', row })
  }
  return {
    status: overall(results.map((result) => ({ flow: '', result }))), ...(options.environment && { environment: options.environment }),
    startedAt, durationMs: Math.round(performance.now() - t0), steps: [], variables: {}, rows: results,
  }
}

const str = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v))
/** The variables with the values that this run really used, so that secret ones can be found in its results. */
const withValues = (variables: Variable[], vars: Row): Variable[] => [
  ...variables.map((v) => (Object.hasOwn(vars, v.key) ? { ...v, value: str(vars[v.key]) } : v)),
  ...Object.entries(vars).filter(([key]) => !variables.some((v) => v.key === key)).map(([key, value]) => ({ id: key, key, value: str(value), secret: false })),
]

/** Removes the secrets of a run, with those that came from `vars` or a data file. */
export function redactRun({ rows, ...result }: RunResult, variables: Variable[], vars: Row = {}): RunResult {
  const safe = redact(result, withValues(variables, vars))
  return rows ? { ...safe, rows: rows.map((r) => redact(r, withValues(variables, { ...vars, ...r.values })) as RowResult) } : safe
}
