import { AlignLeftIcon, CheckIcon, CopyIcon, SquareArrowOutUpRightIcon, Trash2Icon, XIcon } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { cn } from '@/lib/utils'
import type { Body, Check, FlowData, NodeData, Op, RequestData, RequestSpec, Responses, Save, Step } from '../shared/types.ts'
import type { CookieChange } from '../shared/cookies.ts'
import { checkedStatuses, responseFor } from '../shared/contract.ts'
import { MAX_TRIES, MAX_WAIT } from '../shared/engine.ts'
import { keepAll, setInput, type FlowLinks } from '../shared/flows.ts'
import { badLine, formatJson } from '../shared/json.ts'
import { linkedOp } from '../shared/sync.ts'
import { stepName, uid } from '../shared/util.ts'
import { AddButton, Choice, Code, Heading, IconButton, KVEditor, Labeled, Note, Problem, ResizeHandle, confirmDeleteBlocks, methodColor, mono, ms } from './controls.tsx'
import { CodeArea, CodeInput, Highlight } from './highlight.tsx'
import { dateTime, t, translated, type Key } from './i18n.ts'
import { attempt, duplicate, loadLinks, notify, openFlow, patch, removeNode, run, useStore } from './store.ts'

const OPS: [Op, Key][] = [['eq', 'equals'], ['neq', 'does not equal'], ['contains', 'contains'], ['exists', 'exists'], ['missing', 'is missing'], ['lt', 'is less than'], ['gt', 'is greater than'], ['matches', 'matches regex']]
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].map((m) => [m, m] as const)
const BODIES: [Body['mode'], Key | 'JSON'][] = [['none', 'None'], ['json', 'JSON'], ['form', 'Form with files'], ['urlencoded', 'URL-encoded form'], ['text', 'Plain text']]
const CHECKS: [Check['source'], Key][] = [['status', 'Status code'], ['body', 'Response field'], ['header', 'Response header'], ['time', 'Response time (ms)']]
const SAVES: [Save['source'], Key][] = [['body', 'from response field'], ['header', 'from response header'], ['cookie', 'from cookie'], ['status', 'from status code']]
const COOKIE_PROBLEM: Record<NonNullable<CookieChange['problem']>, Key> = { removed: 'removed by the server', secure: 'not kept: it needs https', domain: 'not kept: it is for another host' }
const unary = (op: Op) => op === 'exists' || op === 'missing'
const pane = 'flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3'

const WIDTH = 'flowprobe-settings-width'
const [NARROWEST, NORMAL] = [320, 380]
/** Always leaves a strip of the canvas, so another block can be picked. */
const CANVAS = 160
const widest = () => Math.max(NARROWEST, window.innerWidth - (document.querySelector('main')?.getBoundingClientRect().left ?? 0) - CANVAS)
const savedWidth = () => Number(localStorage.getItem(WIDTH)) || NORMAL
export const settingsWidth = () => Math.min(savedWidth(), widest())

export function Inspector() {
  const [width, setWidth] = useState(savedWidth)
  const node = useStore((s) => s.nodes.find((n) => n.id === s.selected))
  const running = useStore((s) => Boolean(s.running))
  if (!node || node.data.kind === 'start') return null
  const { id, data } = node
  return (
    <aside aria-label={t('Block settings')} style={{ '--width': `max(${NARROWEST}px, min(${width}px, 100vw - var(--library) - ${CANVAS}px))` } as CSSProperties} className="nokey fixed top-[86px] right-0 bottom-0 z-20 flex w-full max-w-[380px] flex-col border-l bg-background shadow-lg max-[760px]:top-0 min-[761px]:w-(--width) min-[761px]:max-w-none min-[1101px]:relative min-[1101px]:inset-auto min-[1101px]:col-start-3 min-[1101px]:row-[3/5] min-[1101px]:min-h-0 min-[1101px]:shadow-none">
      <ResizeHandle label={t('Resize settings')} width={width} normal={NORMAL} min={NARROWEST} max={widest} toWidth={(x) => window.innerWidth - x} keys={-1} onResize={(x) => { setWidth(x); localStorage.setItem(WIDTH, String(x)) }}
        className="absolute inset-y-0 -left-px" />
      <header className="flex items-center gap-0.5 p-2 pb-1">
        <Input className="flex-1 border-transparent px-2 font-semibold md:text-[15px] dark:bg-transparent" value={data.name} aria-label={t('Block name')} onChange={(e) => patch(id, { name: e.target.value })} />
        <IconButton icon={CopyIcon} label={t('Duplicate block')} onClick={() => duplicate(id)} />
        <IconButton icon={Trash2Icon} label={t('Delete block')} onClick={async () => { if (await confirmDeleteBlocks([data.name])) removeNode(id) }} />
        <IconButton icon={XIcon} label={t('Close settings')} onClick={() => useStore.setState((s) => ({ selected: null, nodes: s.nodes.map((n) => ({ ...n, selected: false })) }))} />
      </header>
      {data.kind === 'request' ? <RequestEditor key={id} id={id} data={data} running={running} /> : data.kind === 'flow' ? <FlowEditor key={id} id={id} data={data} /> : <LogicEditor id={id} data={data} />}
    </aside>
  )
}

function LogicEditor({ id, data }: { id: string; data: Exclude<NodeData, { kind: 'start' } | RequestData | FlowData> }) {
  const step = useStore((s) => s.steps.findLast((x) => x.nodeId === id))
  return (
    <div className={pane}>
      {data.kind === 'delay' && <Labeled label={t('Wait time (ms)')}>{(f) => <CodeInput id={f} value={data.ms} onChange={(ms) => patch(id, { ms })} />}</Labeled>}
      {data.kind === 'condition' && <>
        <Labeled label={t('Value')}>{(f) => <CodeInput id={f} value={data.left} placeholder="{{status}}" onChange={(left) => patch(id, { left })} />}</Labeled>
        <Labeled label={t('Comparison')}>{(f) => <Choice id={f} value={data.op} options={translated(OPS)} onChange={(op) => patch(id, { op })} />}</Labeled>
        {!unary(data.op) && <Labeled label={t('Compare with')}>{(f) => <CodeInput id={f} value={data.right} onChange={(right) => patch(id, { right })} />}</Labeled>}
      </>}
      {data.kind === 'loop' && <>
        <Labeled label={t('Repeat')}>{(f) => <Choice id={f} value={data.mode} options={translated<'count' | 'list'>([['count', 'A number of times'], ['list', 'For each item in a list']])} onChange={(mode) => patch(id, { mode })} />}</Labeled>
        <Labeled label={data.mode === 'count' ? t('Times') : t('List')} hint={data.mode === 'count' ? t('Up to 1000.') : t('A saved array such as {{events}}, or a, b, c.')}>{(f) => <CodeInput id={f} value={data.source} onChange={(source) => patch(id, { source })} />}</Labeled>
        <Labeled label={t('Item variable')} hint={t('Blocks after "Each item" can use %item and {{index}}. Fields work too: %field.', { item: `{{${data.item || 'item'}}}`, field: `{{${data.item || 'item'}.id}}` })}>{(f) => <Input id={f} className={cn(mono, 'text-variable')} value={data.item} onChange={(e) => patch(id, { item: e.target.value })} />}</Labeled>
      </>}
      {step?.detail && <Note>{t('Last run: %detail', { detail: step.detail })}</Note>}
      {step?.error && <Problem>{step.error}</Problem>}
    </div>
  )
}

function FlowEditor({ id, data }: { id: string; data: FlowData }) {
  const open = useStore((s) => s.id)
  const environment = useStore((s) => s.environment)
  const flows = useStore((s) => s.flows)
  const steps = useStore((s) => s.steps)
  const openStep = useStore((s) => s.openStep)
  const [links, setLinks] = useState<FlowLinks | null>(null)
  useEffect(() => {
    let current = true
    void attempt(async () => {
      const next = await loadLinks()
      if (current) setLinks(next)
    })
    return () => { current = false }
  }, [open, environment])
  const name = flows.find((f) => f.id === data.flowId)?.name
  const target = links?.flows.find((f) => f.id === data.flowId)
  const edit = (change: Partial<FlowData>) => patch<FlowData>(id, change)
  const choose = (flowId: string) => {
    const next = links!.flows.find((f) => f.id === flowId)!
    // The name follows the flow until someone types another one.
    const named = data.name !== 'Flow' && data.name !== name
    edit({ flowId, inputs: [], saves: keepAll(next.outputs, uid), ...(!named && { name: next.name }) })
  }
  const known = target?.inputs ?? []
  const inputs = [...known, ...data.inputs.filter((i) => !known.some((k) => k.name === i.variable)).map((i) => ({ name: i.variable, value: undefined, secret: false, set: false }))]
  const saves = (i: number, change: Partial<FlowData['saves'][number]>) => edit({ saves: data.saves.map((s, j) => (j === i ? { ...s, ...change } : s)) })
  const own = steps.findLast((s) => s.nodeId === id)
  const inner = steps.filter((s) => s.inside?.nodeId === id)
  return (
    <div className={pane}>
      <Labeled label={t('Flow to run')} hint={t('Flows that run this one are not listed, because they would never end.')}>{(f) => (
        <div className="flex items-center gap-1">
          <Choice id={f} className="w-0 flex-1" value={target ? data.flowId : ''} placeholder={name ?? t('Choose a flow')} options={links?.flows.map((x) => [x.id, x.name] as const) ?? []} onChange={choose} />
          {name !== undefined && <IconButton icon={SquareArrowOutUpRightIcon} label={t('Open this flow')} onClick={() => void attempt(() => openFlow(data.flowId))} />}
        </div>
      )}</Labeled>
      {data.flowId && name === undefined && <Problem>{t('The flow that this block runs was deleted. Choose another one.')}</Problem>}
      {links && name !== undefined && !target && <Problem>{t('This flow also runs the one you have open, so they would never end. Choose another one.')}</Problem>}
      {data.flowId && <>
        <Heading>{t('Values it starts with')}</Heading>
        <Note>{t('Leave a value empty to use the one that the flow has itself. Cookies are shared with it.')}</Note>
        {inputs.map((v) => (
          <Labeled key={v.name} label={v.name}>{(f) => <CodeInput id={f} value={data.inputs.find((i) => i.variable === v.name)?.value ?? ''} placeholder={v.set ? (v.secret ? '••••••' : v.value) : t('not set')} onChange={(value) => edit({ inputs: setInput(data.inputs, v.name, value, uid()) })} />}</Labeled>
        ))}
        <Heading>{t('Values to keep')}</Heading>
        <Note>{t('Later blocks can use these as {{name}}. Type another name if this flow already uses it for something else.')}</Note>
        {data.saves.map((s, i) => (
          <Rule key={s.id} label={t('Remove saved variable')} onRemove={() => edit({ saves: data.saves.filter((_, j) => j !== i) })}>
            <Input className={cn(mono, 'text-variable')} value={s.variable} aria-label={t('Variable name')} placeholder="accessToken" onChange={(e) => saves(i, { variable: e.target.value.trim() })} />
            <Choice label={t('Take from')} value={s.from} options={[...new Set([s.from, ...(target?.outputs ?? [])])].filter(Boolean).map((x) => [x, t('From %name', { name: x })] as const)} onChange={(from) => saves(i, { from })} />
          </Rule>
        ))}
        {target && target.outputs.length > 0 && <AddButton onClick={() => { const from = target.outputs.find((x) => !data.saves.some((s) => s.from === x)) ?? target.outputs[0]; edit({ saves: [...data.saves, { id: uid(), variable: from, from }] }) }}>{t('Save a value')}</AddButton>}
      </>}
      {own?.error && <Problem>{own.error}</Problem>}
      {inner.length > 0 && <>
        <Heading>{t('Steps in the last run')}</Heading>
        {inner.map((s) => <InnerStep key={s.id} step={s} open={s.id === openStep} />)}
      </>}
    </div>
  )
}

/** A step of the flow that a block ran. The first name in its path is that block itself. */
function InnerStep({ step, open }: { step: Step; open: boolean }) {
  const box = useRef<HTMLDetailsElement>(null)
  useEffect(() => {
    if (!open || !box.current) return
    box.current.open = true
    box.current.scrollIntoView({ block: 'nearest' })
  }, [open])
  const label = stepName({ ...step, inside: { nodeId: '', path: step.inside!.path.slice(1) } })
  return (
    <details ref={box} className="rounded-lg border px-2.5 py-1.5 text-sm">
      <summary className="cursor-pointer wrap-anywhere"><b className={step.status === 'fail' ? 'text-destructive' : step.status === 'success' ? 'text-success' : 'text-primary'}>{step.status === 'fail' ? '✗' : step.status === 'success' ? '✓' : '•'}</b> {label}{step.iteration ? ` [${step.iteration}]` : ''}</summary>
      <div className="flex flex-col gap-3 pt-2"><Response steps={[step]} /></div>
    </details>
  )
}

function RequestEditor({ id, data, running }: { id: string; data: RequestData; running: boolean }) {
  const [tab, setTab] = useState('request')
  const steps = useStore((s) => s.steps)
  const viewing = useStore((s) => s.viewing)
  const last = useStore((s) => s.lastSent[id])
  const now = steps.filter((s) => s.nodeId === id)
  // An older run from the history shows only what happened in that run.
  const earlier = !now.length && !viewing ? last : undefined
  const collections = useStore((s) => s.collections)
  const op = useMemo(() => linkedOp(data, collections), [data, collections])
  const off = Boolean(collections.find((c) => c.id === data.ref?.collectionId)?.skipSpec)
  const fromSpec = op && !op.own && collections.some((c) => c.id === data.ref?.collectionId && c.kind === 'openapi')
  const r = data.request
  const edit = (change: Partial<RequestSpec>) => patch<RequestData>(id, { request: { ...r, ...change } })
  const body = (change: Partial<Body>) => edit({ body: { ...r.body, ...change } })
  return <>
    <div className="flex gap-1 px-3 py-1">
      <Choice label={t('Method')} className={cn('font-mono text-xs font-semibold', methodColor(r.method))} value={r.method} options={METHODS} color={methodColor} onChange={(method) => edit({ method })} />
      <CodeInput className="flex-1" value={r.url} aria-label="URL" onChange={(url) => edit({ url })} />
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
        {r.body.mode === 'json' && <JsonEditor value={r.body.text} onChange={(text) => body({ text })} />}
        {r.body.mode === 'text' && <CodeArea value={r.body.text} aria-label={t('Body')} onChange={(text) => body({ text })} />}
        {(r.body.mode === 'form' || r.body.mode === 'urlencoded') && <KVEditor rows={r.body.fields} noun="field" files={r.body.mode === 'form'} onChange={(fields) => body({ fields })} />}
        <Labeled label={t('Timeout (ms)')}>{(f) => <Input id={f} type="number" min={1} value={data.timeoutMs} onChange={(e) => patch<RequestData>(id, { timeoutMs: Math.max(1, Math.round(Number(e.target.value)) || 1) })} />}</Labeled>
        <Heading>{t('Cookies')}</Heading>
        <label className="flex items-start gap-2 text-sm">
          <Checkbox className="mt-0.5" checked={!data.skipCookies} onCheckedChange={(on) => patch<RequestData>(id, { skipCookies: on === true ? undefined : true })} />
          <span>{t('Send and keep cookies')}<small className="block text-xs text-muted-foreground">{t('Sends cookies that earlier responses set, as a browser does. Turn it off to test a request without a login.')}</small></span>
        </label>
      </TabsContent>
      <TabsContent value="checks" className={cn(pane, 'border-t')}><Checks list={data.checks} onChange={(checks) => patch<RequestData>(id, { checks })} />{(op?.responses || fromSpec) && <SpecCheck responses={op.responses} skip={Boolean(data.skipSpec)} off={off} onChange={(skipSpec) => patch<RequestData>(id, { skipSpec })} />}<Retry value={data.retry} onChange={(retry) => patch<RequestData>(id, { retry })} /></TabsContent>
      <TabsContent value="saves" className={cn(pane, 'border-t')}><Saves list={data.saves} onChange={(saves) => patch<RequestData>(id, { saves })} /></TabsContent>
      <TabsContent value="response" className={cn(pane, 'border-t')}><Response steps={earlier?.steps ?? now} from={earlier?.at} responses={data.skipSpec || off ? undefined : op?.responses} /></TabsContent>
    </Tabs>
  </>
}

function JsonEditor({ value, onChange }: { value: string; onChange: (text: string) => void }) {
  const box = useRef<HTMLDivElement>(null)
  const bad = useMemo(() => (value.trim() ? badLine(value) : 0), [value])
  const format = () => {
    const area = box.current?.querySelector('textarea')
    const next = formatJson(value)
    if (!area || next === value) return
    // Typed in rather than replaced, so Ctrl+Z brings the old text back.
    area.focus()
    area.select()
    if (!document.execCommand('insertText', false, next)) onChange(next)
    area.setSelectionRange(0, 0)
    area.parentElement?.parentElement?.scrollTo(0, 0)
  }
  return (
    <div ref={box} className="flex flex-col gap-1.5">
      <div className="flex min-h-7 items-center justify-between gap-2">
        <Button type="button" variant="outline" size="sm" disabled={!value.trim() || bad > 0} onClick={format}><AlignLeftIcon />{t('Format JSON')}</Button>
        {bad > 0 && <span role="status" className="text-xs text-destructive">{t('Not valid JSON (line %n)', { n: bad })}</span>}
      </div>
      <CodeArea json value={value} aria-label={t('Body')} onChange={onChange} />
    </div>
  )
}

const indented = (text: string) => (/^\s*[[{]/.test(text) && !badLine(text) ? formatJson(text) : undefined)
/** Indents and colors a body when it is JSON. Any other text is shown as it is. */
function BodyText({ text }: { text: string }) {
  const json = useMemo(() => indented(text), [text])
  return <Highlight text={json ?? text} json={json !== undefined} variables={false} />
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
        {!unary(c.op) && <CodeInput value={c.value} aria-label={t('Expected value')} placeholder={t('Expected value')} onChange={(value) => edit(i, { value })} />}
      </Rule>
    ))}
    <AddButton onClick={() => onChange([...list, { id: uid(), source: hasStatus ? 'body' : 'status', path: '', op: 'eq', value: hasStatus ? '' : '200' }])}>{t('Add check')}</AddButton>
  </>
}

/** `off` is set when the checks are turned off for the whole collection. */
function SpecCheck({ responses, skip, off, onChange }: { responses?: Responses; skip: boolean; off: boolean; onChange: (skip: boolean | undefined) => void }) {
  return <>
    <Heading>{t('API spec')}</Heading>
    {off ? <Note>{t('Turned off for the whole collection. Turn it on again in the collection’s ⋯ menu.')}</Note> : responses
      ? <label className="flex items-start gap-2 text-sm">
          <Checkbox className="mt-0.5" checked={!skip} onCheckedChange={(on) => onChange(on === true ? undefined : true)} />
          <span>{t('Check the response against the API spec')}<small className="block text-xs text-muted-foreground">{t('Compares fields, types and allowed values. The spec describes: %list.', { list: checkedStatuses(responses).join(', ') })}</small></span>
        </label>
      : <Note>{t('No response schema is known for this request. If the spec has one, sync the collection.')}</Note>}
  </>
}

function Retry({ value = { tries: 1, waitMs: 1000 }, onChange }: { value?: RequestData['retry']; onChange: (r: RequestData['retry']) => void }) {
  const whole = (text: string, min: number, max: number) => Math.min(max, Math.max(min, Math.round(Number(text)) || 0))
  return <>
    <Heading>{t('Try again')}</Heading>
    <Labeled label={t('Number of tries')} hint={t('Sends the request again until every check passes. Use it for work that finishes later. 1 means no second try.')}>{(f) => <Input id={f} type="number" min={1} max={MAX_TRIES} value={value.tries} onChange={(e) => onChange({ ...value, tries: whole(e.target.value, 1, MAX_TRIES) })} />}</Labeled>
    {value.tries > 1 && <Labeled label={t('Wait between tries (ms)')}>{(f) => <Input id={f} type="number" min={0} max={MAX_WAIT} value={value.waitMs} onChange={(e) => onChange({ ...value, waitMs: whole(e.target.value, 0, MAX_WAIT) })} />}</Labeled>}
  </>
}

function Saves({ list, onChange }: { list: Save[]; onChange: (l: Save[]) => void }) {
  const edit = (i: number, change: Partial<Save>) => onChange(list.map((c, j) => (j === i ? { ...c, ...change } : c)))
  return <>
    <Note>{t('Save part of the response as a variable, then use it in later blocks as {{name}}.')}</Note>
    {list.map((s, i) => (
      <Rule key={s.id} label={t('Remove saved variable')} onRemove={() => onChange(list.filter((_, j) => j !== i))}>
        <Input className={cn(mono, 'text-variable')} value={s.variable} aria-label={t('Variable name')} placeholder="accessToken" onChange={(e) => edit(i, { variable: e.target.value.trim() })} />
        <Choice label={t('Take from')} value={s.source} options={translated(SAVES)} onChange={(source) => edit(i, { source })} />
        {s.source !== 'status' && <Input className={mono} value={s.path} aria-label={s.source === 'cookie' ? t('Cookie name') : t('Path')} placeholder={s.source === 'body' ? 'data.accessToken' : s.source === 'cookie' ? 'XSRF-TOKEN' : 'location'} onChange={(e) => edit(i, { path: e.target.value })} />}
      </Rule>
    ))}
    <AddButton onClick={() => onChange([...list, { id: uid(), variable: '', source: 'body', path: '' }])}>{t('Save a value')}</AddButton>
  </>
}

/** Text with a button that copies it. The button stays in its corner while the text scrolls. */
function Copyable({ text, label, children }: { text: () => string; label: string; children: ReactNode }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(timer)
  }, [copied])
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text())
      setCopied(true)
    } catch { notify(t('Could not copy. Select the text and press Ctrl+C.'), true) }
  }
  return (
    <div className="relative [&>pre]:min-h-9 [&>pre]:pr-11">
      <Code>{children}</Code>
      <IconButton icon={copied ? CheckIcon : CopyIcon} label={copied ? t('Copied') : label} className={cn('absolute top-1 right-3 bg-canvas', copied ? 'text-success' : 'text-muted-foreground')} onClick={() => void copy()} />
    </div>
  )
}

/** `from` is set when the steps are not part of the run on screen. */
function Response({ steps, from, responses }: { steps: Step[]; from?: string; responses?: Responses }) {
  const [index, setIndex] = useState(-1)
  useEffect(() => setIndex(-1), [steps.length])
  const step = steps.at(index)
  if (!step) return <Note>{t('No response yet. Press Send to run this block, or run the whole flow.')}</Note>
  const { response, request } = step
  const type = response?.headers.find(([k]) => k === 'content-type')?.[1] ?? ''
  const headerText = (list: [string, string][]) => list.map(([k, v]) => `${k}: ${v}`).join('\n')
  return <>
    {from && <Note>{t('Last response, from %date', { date: dateTime(from) })}</Note>}
    {steps.length > 1 && <Labeled label={t('Iteration')}>{(f) => <Choice id={f} value={String(index < 0 ? steps.length - 1 : index)} options={steps.map((s, i) => [String(i), s.status === 'fail' ? t('%n (failed)', { n: s.iteration ?? i + 1 }) : String(s.iteration ?? i + 1)] as const)} onChange={(v) => setIndex(Number(v))} />}</Labeled>}
    {step.detail && <Note>{step.detail}</Note>}
    {step.status === 'running' && !response && <Note>{t('Waiting for the response…')}</Note>}
    {response && <p className="text-sm"><b className={cn('font-semibold', response.status < 400 ? 'text-success' : 'text-destructive')}>{response.status} {response.statusText}</b> {ms(step.durationMs)} · {t('%n bytes', { n: response.size.toLocaleString() })}</p>}
    {step.error && <Problem>{step.error}</Problem>}
    {step.checks && step.checks.length > 0 && <ul className="flex flex-col gap-1 text-sm">{step.checks.map((c, i) => (
      <li key={i} className="flex gap-1.5"><span className={c.ok ? 'text-success' : 'text-destructive'}>{c.ok ? '✓' : '✗'}</span><span className="wrap-anywhere">{c.label}{!c.ok && <small className="block text-xs text-muted-foreground">{t('Got %value', { value: String(c.actual) })}</small>}</span></li>
    ))}</ul>}
    {response && responses && responseFor(responses, response.status)?.schema === undefined && <Note>{t('The API spec does not describe a body for status %n, so it was not checked.', { n: response.status })}</Note>}
    {step.saved && Object.keys(step.saved).length > 0 && <><Heading>{t('Saved')}</Heading><Code>{Object.entries(step.saved).map(([k, v]) => <div key={k}><span className="text-variable">{k}</span> = {typeof v === 'string' ? v : JSON.stringify(v)}</div>)}</Code></>}
    {step.cookies && step.cookies.length > 0 && <><Heading>{t('Cookies')}</Heading><Code>{step.cookies.map((c, i) => <div key={i}><span className="text-variable">{c.name}</span>{c.problem ? <span className={c.problem === 'removed' ? 'text-muted-foreground' : 'text-destructive'}> ({t(COOKIE_PROBLEM[c.problem])})</span> : ` = ${c.value}`}</div>)}</Code></>}
    {response && <>
      <Heading>{t('Body')}</Heading>
      {response.base64
        ? /^image\/(png|jpeg|gif|webp)/.test(type) ? <img className="max-w-full min-w-12 self-start border [image-rendering:pixelated]" alt="Response" src={`data:${type.split(';')[0]};base64,${response.base64}`} /> : <Note>{t('Binary content (%type)', { type })}</Note>
        : response.body ? <Copyable label={t('Copy body')} text={() => indented(response.body) ?? response.body}><BodyText text={response.body} /></Copyable> : <Code>{t('(empty)')}</Code>}
      <More title={t('Response headers')} label={t('Copy headers')} text={() => headerText(response.headers)}>{headerText(response.headers)}</More>
    </>}
    {request && <More title={t('Sent request')} label={t('Copy sent request')} text={() => `${request.method} ${request.url}\n${headerText(request.headers)}${request.body ? `\n\n${indented(request.body) ?? request.body}` : ''}`.trimEnd()}><b className={cn('font-semibold', methodColor(request.method))}>{request.method}</b>{` ${request.url}\n${headerText(request.headers)}`}{request.body && <>{'\n\n'}<BodyText text={request.body} /></>}</More>}
  </>
}

const More = ({ title, ...rest }: { title: string; label: string; text: () => string; children: ReactNode }) => (
  <details className="text-sm"><summary className="mb-1.5 cursor-pointer font-medium">{title}</summary><Copyable {...rest} /></details>
)
