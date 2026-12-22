import { CopyIcon, Trash2Icon, XIcon } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import type { Body, Check, NodeData, Op, RequestData, RequestSpec, Save, Step } from '../shared/types.ts'
import { uid } from '../shared/util.ts'
import { AddButton, Choice, Code, Heading, IconButton, KVEditor, Labeled, Note, Problem, methodColor, mono, ms } from './controls.tsx'
import { t, translated, type Key } from './i18n.ts'
import { attempt, duplicate, patch, removeNode, run, useStore } from './store.ts'

const OPS: [Op, Key][] = [['eq', 'equals'], ['neq', 'does not equal'], ['contains', 'contains'], ['exists', 'exists'], ['missing', 'is missing'], ['lt', 'is less than'], ['gt', 'is greater than'], ['matches', 'matches regex']]
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].map((m) => [m, m] as const)
const BODIES: [Body['mode'], Key | 'JSON'][] = [['none', 'None'], ['json', 'JSON'], ['form', 'Form with files'], ['urlencoded', 'URL-encoded form'], ['text', 'Plain text']]
const CHECKS: [Check['source'], Key][] = [['status', 'Status code'], ['body', 'Response field'], ['header', 'Response header'], ['time', 'Response time (ms)']]
const SAVES: [Save['source'], Key][] = [['body', 'from response field'], ['header', 'from response header'], ['status', 'from status code']]
const unary = (op: Op) => op === 'exists' || op === 'missing'
const pretty = (text: string) => { try { return JSON.stringify(JSON.parse(text), null, 2) } catch { return text } }
const pane = 'flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3'

export function Inspector() {
  const node = useStore((s) => s.nodes.find((n) => n.id === s.selected))
  const running = useStore((s) => Boolean(s.running))
  if (!node || node.data.kind === 'start') return null
  const { id, data } = node
  return (
    <aside aria-label={t('Block settings')} className="nokey fixed top-[86px] right-0 bottom-0 z-20 flex w-full max-w-[380px] flex-col border-l bg-background shadow-lg max-[760px]:top-0 min-[1101px]:static min-[1101px]:col-start-3 min-[1101px]:row-[3/5] min-[1101px]:min-h-0 min-[1101px]:w-[380px] min-[1101px]:shadow-none">
      <header className="flex items-center gap-0.5 p-2 pb-1">
        <Input className="flex-1 border-transparent px-2 font-semibold md:text-[15px] dark:bg-transparent" value={data.name} aria-label={t('Block name')} onChange={(e) => patch(id, { name: e.target.value })} />
        <IconButton icon={CopyIcon} label={t('Duplicate block')} onClick={() => duplicate(id)} />
        <IconButton icon={Trash2Icon} label={t('Delete block')} onClick={() => removeNode(id)} />
        <IconButton icon={XIcon} label={t('Close settings')} onClick={() => useStore.setState((s) => ({ selected: null, nodes: s.nodes.map((n) => ({ ...n, selected: false })) }))} />
      </header>
      {data.kind === 'request' ? <RequestEditor key={id} id={id} data={data} running={running} /> : <LogicEditor id={id} data={data} />}
    </aside>
  )
}

function LogicEditor({ id, data }: { id: string; data: Exclude<NodeData, { kind: 'start' } | RequestData> }) {
  const step = useStore((s) => s.steps.findLast((x) => x.nodeId === id))
  return (
    <div className={pane}>
      {data.kind === 'delay' && <Labeled label={t('Wait time (ms)')}>{(f) => <Input id={f} value={data.ms} inputMode="numeric" onChange={(e) => patch(id, { ms: e.target.value })} />}</Labeled>}
      {data.kind === 'condition' && <>
        <Labeled label={t('Value')}>{(f) => <Input id={f} className={mono} value={data.left} placeholder="{{status}}" onChange={(e) => patch(id, { left: e.target.value })} />}</Labeled>
        <Labeled label={t('Comparison')}>{(f) => <Choice id={f} value={data.op} options={translated(OPS)} onChange={(op) => patch(id, { op })} />}</Labeled>
        {!unary(data.op) && <Labeled label={t('Compare with')}>{(f) => <Input id={f} className={mono} value={data.right} onChange={(e) => patch(id, { right: e.target.value })} />}</Labeled>}
      </>}
      {data.kind === 'loop' && <>
        <Labeled label={t('Repeat')}>{(f) => <Choice id={f} value={data.mode} options={translated<'count' | 'list'>([['count', 'A number of times'], ['list', 'For each item in a list']])} onChange={(mode) => patch(id, { mode })} />}</Labeled>
        <Labeled label={data.mode === 'count' ? t('Times') : t('List')} hint={data.mode === 'count' ? t('Up to 1000.') : t('A saved array such as {{events}}, or a, b, c.')}>{(f) => <Input id={f} className={mono} value={data.source} onChange={(e) => patch(id, { source: e.target.value })} />}</Labeled>
        <Labeled label={t('Item variable')} hint={t('Blocks after "Each item" can use %item and {{index}}. Fields work too: %field.', { item: `{{${data.item || 'item'}}}`, field: `{{${data.item || 'item'}.id}}` })}>{(f) => <Input id={f} className={mono} value={data.item} onChange={(e) => patch(id, { item: e.target.value })} />}</Labeled>
      </>}
      {step?.detail && <Note>{t('Last run: %detail', { detail: step.detail })}</Note>}
      {step?.error && <Problem>{step.error}</Problem>}
    </div>
  )
}

function RequestEditor({ id, data, running }: { id: string; data: RequestData; running: boolean }) {
  const [tab, setTab] = useState('request')
  const steps = useStore((s) => s.steps)
  const r = data.request
  const edit = (change: Partial<RequestSpec>) => patch<RequestData>(id, { request: { ...r, ...change } })
  const body = (change: Partial<Body>) => edit({ body: { ...r.body, ...change } })
  return <>
    <div className="flex gap-1 px-3 py-1">
      <Choice label={t('Method')} className={cn('font-mono text-xs font-semibold', methodColor(r.method))} value={r.method} options={METHODS} onChange={(method) => edit({ method })} />
      <Input className={cn(mono, 'flex-1')} value={r.url} aria-label="URL" spellCheck={false} onChange={(e) => edit({ url: e.target.value })} />
      <Button type="button" variant="outline" disabled={running} title={t('Runs only this block, using variables from the last run')} onClick={() => { setTab('response'); void attempt(() => run(id)) }}>{t('Send')}</Button>
    </div>
    {data.missing && <div className="px-3 pt-2"><Problem>{t('This endpoint was removed in the last API sync.')} <button type="button" className="text-left underline" onClick={() => patch<RequestData>(id, { missing: false, ref: undefined, base: undefined })}>{t('Keep it as a standalone request')}</button></Problem></div>}
    <Tabs value={tab} onValueChange={setTab} className="min-h-0 flex-1 gap-0">
      <TabsList variant="line" className="mx-2 mt-1 mb-1.5">
        <TabsTrigger value="request">{t('Request')}</TabsTrigger>
        <TabsTrigger value="checks">{t('Checks')} {data.checks.length || ''}</TabsTrigger>
        <TabsTrigger value="saves">{t('Save')} {data.saves.length || ''}</TabsTrigger>
        <TabsTrigger value="response">{t('Response')}</TabsTrigger>
      </TabsList>
      <TabsContent value="request" className={cn(pane, 'border-t')}>
        <Heading>{t('Query parameters')}</Heading>
        <KVEditor rows={r.query} noun="parameter" onChange={(query) => edit({ query })} />
        <Heading>{t('Headers')}</Heading>
        <KVEditor rows={r.headers} noun="header" onChange={(headers) => edit({ headers })} />
        <Heading>{t('Body')}</Heading>
        <Choice label={t('Body type')} className="w-full" value={r.body.mode} options={BODIES.map(([v, text]) => [v, text === 'JSON' ? text : t(text)] as const)} onChange={(mode) => body({ mode })} />
        {(r.body.mode === 'json' || r.body.mode === 'text') && <Textarea className={cn(mono, 'min-h-40 shrink-0')} value={r.body.text} aria-label={t('Body')} spellCheck={false} onChange={(e) => body({ text: e.target.value })} />}
        {(r.body.mode === 'form' || r.body.mode === 'urlencoded') && <KVEditor rows={r.body.fields} noun="field" files={r.body.mode === 'form'} onChange={(fields) => body({ fields })} />}
        <Labeled label={t('Timeout (ms)')}>{(f) => <Input id={f} type="number" min={1} value={data.timeoutMs} onChange={(e) => patch<RequestData>(id, { timeoutMs: Math.max(1, Math.round(Number(e.target.value)) || 1) })} />}</Labeled>
      </TabsContent>
      <TabsContent value="checks" className={cn(pane, 'border-t')}><Checks list={data.checks} onChange={(checks) => patch<RequestData>(id, { checks })} /></TabsContent>
      <TabsContent value="saves" className={cn(pane, 'border-t')}><Saves list={data.saves} onChange={(saves) => patch<RequestData>(id, { saves })} /></TabsContent>
      <TabsContent value="response" className={cn(pane, 'border-t')}><Response steps={steps.filter((s) => s.nodeId === id)} /></TabsContent>
    </Tabs>
  </>
}

const Rule = ({ label, onRemove, children }: { label: string; onRemove: () => void; children: ReactNode }) => (
  <div className="flex items-start gap-1 rounded-lg bg-muted p-2.5 pr-1.5">
    <div className="flex min-w-0 flex-1 flex-col gap-1.5 [&_[data-slot=input]]:bg-background [&_[data-slot=select-trigger]]:w-full [&_[data-slot=select-trigger]]:bg-background">{children}</div>
    <IconButton icon={XIcon} label={label} onClick={onRemove} />
  </div>
)

function Checks({ list, onChange }: { list: Check[]; onChange: (l: Check[]) => void }) {
  const edit = (i: number, change: Partial<Check>) => onChange(list.map((c, j) => (j === i ? { ...c, ...change } : c)))
  const hasStatus = list.some((c) => c.source === 'status')
  return <>
    <Note>{t('The block follows Success only if every check passes. Without a status check, any status of 400 or above fails.')}</Note>
    {list.map((c, i) => (
      <Rule key={c.id} label={t('Remove check')} onRemove={() => onChange(list.filter((_, j) => j !== i))}>
        <Choice label={t('Check')} value={c.source} options={translated(CHECKS)} onChange={(source) => edit(i, { source })} />
        {(c.source === 'body' || c.source === 'header') && <Input className={mono} value={c.path} aria-label={c.source === 'body' ? t('Field path') : t('Header name')} placeholder={c.source === 'body' ? 'data.items[0].id' : 'content-type'} onChange={(e) => edit(i, { path: e.target.value })} />}
        <Choice label={t('Comparison')} value={c.op} options={translated(OPS)} onChange={(op) => edit(i, { op })} />
        {!unary(c.op) && <Input className={mono} value={c.value} aria-label={t('Expected value')} placeholder={t('Expected value')} onChange={(e) => edit(i, { value: e.target.value })} />}
      </Rule>
    ))}
    <AddButton onClick={() => onChange([...list, { id: uid(), source: hasStatus ? 'body' : 'status', path: '', op: 'eq', value: hasStatus ? '' : '200' }])}>{t('Add check')}</AddButton>
  </>
}

function Saves({ list, onChange }: { list: Save[]; onChange: (l: Save[]) => void }) {
  const edit = (i: number, change: Partial<Save>) => onChange(list.map((c, j) => (j === i ? { ...c, ...change } : c)))
  return <>
    <Note>{t('Save part of the response as a variable, then use it in later blocks as {{name}}.')}</Note>
    {list.map((s, i) => (
      <Rule key={s.id} label={t('Remove saved variable')} onRemove={() => onChange(list.filter((_, j) => j !== i))}>
        <Input className={mono} value={s.variable} aria-label={t('Variable name')} placeholder="accessToken" onChange={(e) => edit(i, { variable: e.target.value.trim() })} />
        <Choice label={t('Take from')} value={s.source} options={translated(SAVES)} onChange={(source) => edit(i, { source })} />
        {s.source !== 'status' && <Input className={mono} value={s.path} aria-label={t('Path')} placeholder={s.source === 'body' ? 'data.accessToken' : 'location'} onChange={(e) => edit(i, { path: e.target.value })} />}
      </Rule>
    ))}
    <AddButton onClick={() => onChange([...list, { id: uid(), variable: '', source: 'body', path: '' }])}>{t('Save a value')}</AddButton>
  </>
}

function Response({ steps }: { steps: Step[] }) {
  const [index, setIndex] = useState(-1)
  useEffect(() => setIndex(-1), [steps.length])
  const step = steps.at(index)
  if (!step) return <Note>{t('No response yet. Press Send to run this block, or run the whole flow.')}</Note>
  const { response, request } = step
  const type = response?.headers.find(([k]) => k === 'content-type')?.[1] ?? ''
  return <>
    {steps.length > 1 && <Labeled label={t('Iteration')}>{(f) => <Choice id={f} value={String(index < 0 ? steps.length - 1 : index)} options={steps.map((s, i) => [String(i), s.status === 'fail' ? t('%n (failed)', { n: s.iteration ?? i + 1 }) : String(s.iteration ?? i + 1)] as const)} onChange={(v) => setIndex(Number(v))} />}</Labeled>}
    {step.status === 'running' && <Note>{t('Waiting for the response…')}</Note>}
    {response && <p className="text-sm"><b className={cn('font-semibold', response.status < 400 ? 'text-success' : 'text-destructive')}>{response.status} {response.statusText}</b> {ms(step.durationMs)} · {t('%n bytes', { n: response.size.toLocaleString() })}</p>}
    {step.error && <Problem>{step.error}</Problem>}
    {step.checks && step.checks.length > 0 && <ul className="flex flex-col gap-1 text-sm">{step.checks.map((c, i) => (
      <li key={i} className="flex gap-1.5"><span className={c.ok ? 'text-success' : 'text-destructive'}>{c.ok ? '✓' : '✗'}</span><span className="wrap-anywhere">{c.label}{!c.ok && <small className="block text-xs text-muted-foreground">{t('Got %value', { value: String(c.actual) })}</small>}</span></li>
    ))}</ul>}
    {step.saved && Object.keys(step.saved).length > 0 && <><Heading>{t('Saved')}</Heading><Code>{Object.entries(step.saved).map(([k, v]) => `${k} = ${typeof v === 'string' ? v : JSON.stringify(v)}`).join('\n')}</Code></>}
    {response && <>
      <Heading>{t('Body')}</Heading>
      {response.base64
        ? /^image\/(png|jpeg|gif|webp)/.test(type) ? <img className="max-w-full min-w-12 self-start border [image-rendering:pixelated]" alt="Response" src={`data:${type.split(';')[0]};base64,${response.base64}`} /> : <Note>{t('Binary content (%type)', { type })}</Note>
        : <Code>{pretty(response.body) || t('(empty)')}</Code>}
      <More title={t('Response headers')}>{response.headers.map(([k, v]) => `${k}: ${v}`).join('\n')}</More>
    </>}
    {request && <More title={t('Sent request')}>{`${request.method} ${request.url}\n${request.headers.map(([k, v]) => `${k}: ${v}`).join('\n')}${request.body ? `\n\n${request.body}` : ''}`}</More>}
  </>
}

const More = ({ title, children }: { title: string; children: string }) => (
  <details className="text-sm"><summary className="mb-1.5 cursor-pointer font-medium">{title}</summary><Code>{children}</Code></details>
)
