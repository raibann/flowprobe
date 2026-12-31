import type { RowResult, RunResult, Step } from './types.ts'
import { stepName } from './util.ts'

const esc = (s: unknown) =>
  String(s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
const problem = (s: Step) => s.error ?? s.checks?.filter((c) => !c.ok).map((c) => `${c.label} (got ${c.actual})`).join('; ') ?? ''
const title = (s: Step) => (s.iteration ? `${stepName(s)} [${s.iteration}]` : stepName(s))

export type ReportFormat = 'json' | 'junit' | 'html'

export type FlowRun = { flow: string; result: RunResult }
/** Failed when any flow failed. A stopped one counts only when none did. */
export const overall = (runs: FlowRun[]): RunResult['status'] => (['failed', 'stopped'] as const).find((s) => runs.some((r) => r.result.status === s)) ?? 'passed'

export const report = (format: ReportFormat, flow: string, result: RunResult) => reportAll(format, [{ flow, result }])

/** Each row of a data file is reported like a flow of its own. */
const split = (runs: FlowRun[]): FlowRun[] => runs.flatMap(({ flow, result }) => result.rows?.map((r, i) => ({ flow: `${flow} [row ${i + 1}]`, result: r })) ?? [{ flow, result }])

/** One report for flows that ran together. With a single flow, it is the report of that flow. */
export function reportAll(format: ReportFormat, runs: FlowRun[], durationMs = runs[0].result.durationMs): string {
  const [{ flow, result }] = runs
  const single = runs.length === 1
  if (format === 'json') return JSON.stringify(single ? { flow, ...result } : { status: overall(runs), durationMs, flows: runs.map((r) => ({ flow: r.flow, ...r.result })) }, null, 2)
  const parts = split(runs)
  if (format === 'junit') return `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites>\n${parts.map(suite).join('')}</testsuites>\n`
  const plain = single && !result.rows
  const counted = single ? parts : runs
  const passed = `${counted.filter((r) => r.result.status === 'passed').length} of ${counted.length} ${single ? 'rows' : 'flows'} passed`
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${single ? esc(flow) : `${runs.length} flows`}: ${overall(runs)}</title>
<style>:root{color-scheme:light dark}body{font:15px/1.5 system-ui,sans-serif;max-width:860px;margin:40px auto;padding:0 20px}h2{margin-top:40px}details{border-top:1px solid #8884;padding:10px 0}summary{cursor:pointer}summary span{float:right;opacity:.7}.success,.passed{color:#2a9d5c}.fail,.failed{color:#d8483e}pre{background:#8881;padding:12px;border-radius:6px;white-space:pre-wrap;overflow-wrap:anywhere}</style>
${plain ? section(runs[0], 'h1') : `<h1>${single ? `${esc(flow)}: ` : ''}${passed}</h1><p>${durationMs} ms</p><ul>${parts.map((r, i) => `<li><b class="${r.result.status}">${r.result.status}</b> <a href="#flow-${i}">${esc(r.flow)}</a></li>`).join('')}</ul>\n${parts.map((r, i) => section(r, 'h2', ` id="flow-${i}"`)).join('\n')}`}</html>`
}

function suite({ flow: name, result: r }: FlowRun): string {
  const failed = r.steps.filter((s) => s.status === 'fail')
  const cases = r.steps.map((s) =>
    `    <testcase classname="${esc(name)}" name="${esc(title(s))}" time="${s.durationMs / 1000}">${s.status === 'fail' ? `<failure message="${esc(problem(s))}"/>` : ''}</testcase>`)
  // Flow-level problems have no block of their own, but CI still has to see them.
  if (r.error || r.status === 'stopped') cases.push(`    <testcase classname="${esc(name)}" name="Flow"><error message="${esc(r.error ?? 'The run was stopped.')}"/></testcase>`)
  return `  <testsuite name="${esc(name)}" tests="${cases.length}" failures="${failed.length}" errors="${cases.length - r.steps.length}" time="${r.durationMs / 1000}" timestamp="${esc(r.startedAt)}">\n${r.environment ? `    <properties><property name="environment" value="${esc(r.environment)}"/></properties>\n` : ''}${cases.join('\n')}\n  </testsuite>\n`
}

function section({ flow: name, result: r }: FlowRun, heading: 'h1' | 'h2', id = ''): string {
  const values = 'values' in r ? Object.entries((r as RowResult).values).map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`).join(', ') : ''
  const failed = r.steps.filter((s) => s.status === 'fail')
  const rows = r.steps.map((s) => `<details${s.status === 'fail' ? ' open' : ''}><summary><b class="${s.status}">${s.status === 'fail' ? 'Failed' : 'Passed'}</b> ${esc(title(s))}<span>${s.response ? `${s.response.status} · ` : ''}${s.durationMs} ms</span></summary>
${s.error ? `<p class="fail">${esc(s.error)}</p>` : ''}${s.detail ? `<p>${esc(s.detail)}</p>` : ''}${s.checks?.length ? `<ul>${s.checks.map((c) => `<li class="${c.ok ? '' : 'fail'}">${c.ok ? '✓' : '✗'} ${esc(c.label)}${c.ok ? '' : ` (got ${esc(c.actual)})`}</li>`).join('')}</ul>` : ''}
${s.request ? `<pre>${esc(`${s.request.method} ${s.request.url}`)}${s.request.body ? `\n\n${esc(s.request.body)}` : ''}</pre>` : ''}${s.response?.body ? `<pre>${esc(s.response.body.slice(0, 5000))}</pre>` : ''}</details>`).join('\n')
  return `<${heading}${id}>${esc(name)}</${heading}><p>${esc(r.status)} · ${r.environment ? `${esc(r.environment)} · ` : ''}${r.steps.length - failed.length} of ${r.steps.length} steps passed · ${r.durationMs} ms · ${esc(r.startedAt)}</p>${values ? `<p>${esc(values)}</p>` : ''}${r.error ? `<p class="fail">${esc(r.error)}</p>` : ''}
${rows}`
}
