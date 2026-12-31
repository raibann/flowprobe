import type { RunResult, Step } from './types.ts'

const esc = (s: unknown) =>
  String(s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
const problem = (s: Step) => s.error ?? s.checks?.filter((c) => !c.ok).map((c) => `${c.label} (got ${c.actual})`).join('; ') ?? ''
const title = (s: Step) => (s.iteration ? `${s.name} [${s.iteration}]` : s.name)

export type ReportFormat = 'json' | 'junit' | 'html'

export function report(format: ReportFormat, name: string, r: RunResult): string {
  if (format === 'json') return JSON.stringify({ flow: name, ...r }, null, 2)
  const failed = r.steps.filter((s) => s.status === 'fail')
  if (format === 'junit') {
    const cases = r.steps.map((s) =>
      `    <testcase classname="${esc(name)}" name="${esc(title(s))}" time="${s.durationMs / 1000}">${s.status === 'fail' ? `<failure message="${esc(problem(s))}"/>` : ''}</testcase>`)
    // Flow-level problems have no block of their own, but CI still has to see them.
    if (r.error || r.status === 'stopped') cases.push(`    <testcase classname="${esc(name)}" name="Flow"><error message="${esc(r.error ?? 'The run was stopped.')}"/></testcase>`)
    return `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites>\n  <testsuite name="${esc(name)}" tests="${cases.length}" failures="${failed.length}" errors="${cases.length - r.steps.length}" time="${r.durationMs / 1000}" timestamp="${esc(r.startedAt)}">\n${r.environment ? `    <properties><property name="environment" value="${esc(r.environment)}"/></properties>\n` : ''}${cases.join('\n')}\n  </testsuite>\n</testsuites>\n`
  }
  const rows = r.steps.map((s) => `<details${s.status === 'fail' ? ' open' : ''}><summary><b class="${s.status}">${s.status === 'fail' ? 'Failed' : 'Passed'}</b> ${esc(title(s))}<span>${s.response ? `${s.response.status} · ` : ''}${s.durationMs} ms</span></summary>
${s.error ? `<p class="fail">${esc(s.error)}</p>` : ''}${s.detail ? `<p>${esc(s.detail)}</p>` : ''}${s.checks?.length ? `<ul>${s.checks.map((c) => `<li class="${c.ok ? '' : 'fail'}">${c.ok ? '✓' : '✗'} ${esc(c.label)}${c.ok ? '' : ` (got ${esc(c.actual)})`}</li>`).join('')}</ul>` : ''}
${s.request ? `<pre>${esc(`${s.request.method} ${s.request.url}`)}${s.request.body ? `\n\n${esc(s.request.body)}` : ''}</pre>` : ''}${s.response?.body ? `<pre>${esc(s.response.body.slice(0, 5000))}</pre>` : ''}</details>`).join('\n')
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(name)}: ${r.status}</title>
<style>:root{color-scheme:light dark}body{font:15px/1.5 system-ui,sans-serif;max-width:860px;margin:40px auto;padding:0 20px}details{border-top:1px solid #8884;padding:10px 0}summary{cursor:pointer}summary span{float:right;opacity:.7}.success{color:#2a9d5c}.fail{color:#d8483e}pre{background:#8881;padding:12px;border-radius:6px;white-space:pre-wrap;overflow-wrap:anywhere}</style>
<h1>${esc(name)}</h1><p>${esc(r.status)} · ${r.environment ? `${esc(r.environment)} · ` : ''}${r.steps.length - failed.length} of ${r.steps.length} steps passed · ${r.durationMs} ms · ${esc(r.startedAt)}</p>${r.error ? `<p class="fail">${esc(r.error)}</p>` : ''}
${rows}</html>`
}
