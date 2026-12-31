import { Background, ReactFlow, ReactFlowProvider, SelectionMode, useNodesInitialized, useReactFlow, type Viewport } from '@xyflow/react'
import { ChevronRightIcon, GitForkIcon, HandIcon, LanguagesIcon, LayoutGridIcon, ListOrderedIcon, MaximizeIcon, MinusIcon, MonitorIcon, MoonIcon, MousePointer2Icon, PlayIcon, PlusIcon, SparklesIcon, SquareIcon, SunIcon, TerminalIcon, Trash2Icon, Undo2Icon, XIcon } from 'lucide-react'
import { useTheme } from 'next-themes'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Separator } from '@/components/ui/separator'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import { parseCurl } from '../shared/curl.ts'
import { SENSITIVE } from '../shared/redact.ts'
import type { Collection, FlowNode, ImportedOp, NodeData, Step } from '../shared/types.ts'
import { emptyRequest, errorMessage, requestNode } from '../shared/util.ts'
import { AgentDialog } from './AgentDialog.tsx'
import { IconButton, IconChoice, Labeled, Method, Note, Problem, STATUS, confirmDeleteBlocks, mono, ms } from './controls.tsx'
import { EnvironmentSwitch } from './Environments.tsx'
import { DataRunButton } from './DataRun.tsx'
import { FlowTabs, NewCollectionHost, newCollection } from './Collections.tsx'
import { dateTime, setLang, t, useLang, type Key, type Lang } from './i18n.ts'
import { ImportDialog } from './ImportDialog.tsx'
import { Inspector, settingsWidth } from './Inspector.tsx'
import { Logo } from './Logo.tsx'
import { BLOCK_ICONS, nodeTypes } from './nodes.tsx'
import { Sidebar } from './Sidebar.tsx'
import { addNode, addOp, beforeChange, blocksFor, boot, closeRun, connect, notify, onEdgesChange, onNodesChange, run, selectBlock, showRow, tidy, undo, useStore } from './store.ts'

const BLOCKS: [keyof typeof BLOCK_ICONS, Key, () => NodeData][] = [
  ['request', 'Request', () => requestNode('New request', emptyRequest())],
  ['condition', 'Condition', () => ({ kind: 'condition', name: 'Condition', left: '', op: 'eq', right: '' })],
  ['loop', 'Loop', () => ({ kind: 'loop', name: 'Loop', mode: 'count', source: '3', item: 'item' })],
  ['delay', 'Delay', () => ({ kind: 'delay', name: 'Delay', ms: '1000' })],
  ['flow', 'Flow', () => ({ kind: 'flow', name: 'Flow', flowId: '', inputs: [], saves: [] })],
]

const TOOL = 'flowprobe-tool'

const splash = 'grid min-h-screen place-content-center justify-items-center gap-3'

export function App() {
  useLang()
  const ready = useStore((s) => s.ready)
  const [failed, setFailed] = useState('')
  const started = useRef(false)
  useEffect(() => {
    if (started.current) return
    started.current = true
    boot().catch((e) => setFailed(errorMessage(e)))
  }, [])
  if (failed) return <main className={splash}><Problem>{failed}</Problem><Button type="button" variant="outline" onClick={() => location.reload()}>{t('Try again')}</Button></main>
  if (!ready) return <main className={splash}><Note>{t('Opening your flows…')}</Note></main>
  return <ReactFlowProvider><Workspace /></ReactFlowProvider>
}

function Workspace() {
  const [dialog, setDialog] = useState<{ type: 'import'; into?: Collection } | { type: 'curl' } | null>(null)
  const canvas = useRef<HTMLDivElement>(null)
  const { screenToFlowPosition, fitView, getViewport, setViewport, setCenter, getZoom, zoomIn, zoomOut, getInternalNode } = useReactFlow()
  /** Dragging the empty canvas moves it (hand) or draws a box around blocks (select). */
  const [tool, setTool] = useState(() => (localStorage.getItem(TOOL) === 'select' ? 'select' : 'hand'))
  const pick = (next: 'hand' | 'select') => { setTool(next); localStorage.setItem(TOOL, next) }
  const id = useStore((s) => s.id)
  const nodes = useStore((s) => s.nodes)
  const edges = useStore((s) => s.edges)
  const steps = useStore((s) => s.steps)

  // Blocks have no size until they are measured, so fitting earlier would clip them.
  const measured = useNodesInitialized()
  const fitted = useRef('')
  // Each flow keeps its own scroll position and zoom.
  const views = useRef(new Map<string, Viewport>())
  useEffect(() => {
    const view = views.current.get(id)
    if (view) {
      fitted.current = id
      void setViewport(view)
    }
    return () => { if (fitted.current === id) views.current.set(id, getViewport()) }
  }, [id, getViewport, setViewport])
  useEffect(() => {
    if (!measured || fitted.current === id) return
    fitted.current = id
    void fitView({ padding: '5%', maxZoom: 1 })
  }, [id, measured, fitView])
  useEffect(() => {
    // Captured first, so Ctrl+Enter does not also press the focused button.
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('[role=dialog], [role=alertdialog]')) return
      if (!(e.ctrlKey || e.metaKey)) {
        const next = ({ v: 'select', h: 'hand' } as const)[e.key.toLowerCase()]
        if (next && !e.altKey && !(e.target as HTMLElement).closest('input, textarea, select, [role=listbox], [role=menu]')) pick(next)
        return
      }
      if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); void run() }
      if (e.key === 'z' && !e.shiftKey && !(e.target as HTMLElement).closest('input, textarea, select')) { e.preventDefault(); undo() }
    }
    addEventListener('keydown', onKey, true)
    return () => removeEventListener('keydown', onKey, true)
  }, [])

  /** Right of the selected block (or the last one), moved down past anything in the way and scrolled into view. */
  const spot = () => {
    const { nodes: all, selected } = useStore.getState()
    const from = all.find((n) => n.id === selected) ?? all.at(-1)!
    const p = { x: from.position.x + (from.type === 'start' ? 200 : 290), y: from.position.y }
    while (all.some((n) => p.x < n.position.x + (n.type === 'start' ? 120 : 240) && n.position.x < p.x + 240 && Math.abs(n.position.y - p.y) < 170)) p.y += 40
    const box = canvas.current!.getBoundingClientRect()
    const min = screenToFlowPosition({ x: box.left, y: box.top })
    // Adding a block opens the settings panel, which takes its width from the right.
    const panel = selected ? 0 : settingsWidth()
    const max = screenToFlowPosition({ x: box.right - panel, y: box.bottom })
    if (p.x < min.x || p.y < min.y || p.x + 230 > max.x || p.y + 200 > max.y) void setCenter(p.x + 115 + panel / 2 / getZoom(), p.y + 80, { zoom: getZoom(), duration: 200 })
    return p
  }
  /** Shows the block of a request that the flow already has, or the next one when it has several. Adds it otherwise. */
  const showOrAdd = (c: Collection, op: ImportedOp) => {
    const blocks = blocksFor(c, op)
    if (!blocks.length) return addOp(c, op, spot())
    const { selected } = useStore.getState()
    const now = blocks.findIndex((n) => n.id === selected)
    const next = blocks[(now + 1) % blocks.length]
    if (now < 0) notify(t('Already in this flow. To add it again, drag it onto the canvas.'))
    const panel = selected ? 0 : settingsWidth()
    const zoom = Math.max(getZoom(), 0.6)
    void setCenter(next.position.x + 115 + panel / 2 / zoom, next.position.y + 80, { zoom, duration: 200 })
    selectBlock(next.id)
  }
  const inFlow = (act: (c: Collection, op: ImportedOp) => void) => (c: Collection, op: ImportedOp) => (id ? act(c, op) : notify(t('Open a flow first.'), true))
  const taken = new Set(steps.filter((s) => s.port).map((s) => `${s.nodeId}:${s.port}`))
  const shown = edges.map((e) => {
    const from = nodes.find((n) => n.id === e.source)
    const hit = from?.type === 'start' ? steps.some((s) => s.nodeId === e.target) : taken.has(`${e.source}:${e.sourceHandle}`) || (e.sourceHandle === 'each' && steps.some((s) => s.nodeId === e.target))
    return { ...e, className: `${hit ? 'taken' : ''} ${e.sourceHandle === 'fail' ? 'fail' : ''}` }
  })

  return (
    <div className="grid h-screen grid-cols-[minmax(0,1fr)] grid-rows-[auto_auto_auto_minmax(0,1fr)_auto] text-sm min-[761px]:grid-cols-[auto_minmax(0,1fr)_auto] min-[761px]:grid-rows-[auto_auto_minmax(0,1fr)_auto]">
      <TopBar />
      <Sidebar onImport={(into) => setDialog({ type: 'import', into })} onOpen={inFlow(showOrAdd)} onAdd={inFlow((c, op) => addOp(c, op, spot()))} />
      <FlowTabs />
      <main className="relative row-start-4 min-h-0 min-[761px]:col-start-2 min-[761px]:row-start-3" ref={canvas}
        onDragOver={(e) => { if (id && e.dataTransfer.types.includes('application/flowprobe')) e.preventDefault() }}
        onDrop={(e) => {
          const raw = e.dataTransfer.getData('application/flowprobe')
          if (!raw) return
          const [cid, key] = JSON.parse(raw) as [string, string]
          const c = useStore.getState().collections.find((x) => x.id === cid)
          const op = c?.ops.find((o: ImportedOp) => o.opKey === key)
          if (c && op) addOp(c, op, screenToFlowPosition({ x: e.clientX, y: e.clientY }))
        }}>
        {id ? <><ReactFlow<FlowNode> nodes={nodes} edges={shown} nodeTypes={nodeTypes} minZoom={0.15} maxZoom={1.75}
          onNodesChange={onNodesChange} onEdgesChange={onEdgesChange} onConnect={connect}
          isValidConnection={(c) => c.source !== c.target}
          panOnDrag={tool === 'hand' ? true : [1, 2]} selectionOnDrag={tool === 'select'} selectionMode={SelectionMode.Partial}
          onSelectionStart={() => useStore.setState({ selected: null })}
          onNodeDragStart={beforeChange} onSelectionDragStart={beforeChange}
          onNodeClick={(e, n) => useStore.setState({ selected: n.type === 'start' || e.ctrlKey || e.metaKey || e.shiftKey ? null : n.id })}
          onPaneClick={() => useStore.setState({ selected: null })}
          onBeforeDelete={async ({ nodes: gone, edges: cut }) => {
            const keep = gone.filter((n) => n.type !== 'start')
            if (!keep.length && !cut.length) return false
            // A line on its own is quick to draw again, so only blocks need an answer.
            if (keep.length && !(await confirmDeleteBlocks(keep.map(blockName)))) return false
            beforeChange()
            return { nodes: keep, edges: keep.length === gone.length ? cut : cut.filter((e) => keep.some((n) => n.id === e.source || n.id === e.target)) }
          }}
          onNodesDelete={() => useStore.setState({ selected: null })}
          deleteKeyCode={['Backspace', 'Delete']}>
          <Background gap={20} size={2.4} />
        </ReactFlow>
        <SelectionBar />
        <div className="absolute bottom-3.5 left-3 z-10 flex flex-col rounded-lg border bg-card p-0.5 shadow-sm" role="toolbar" aria-label={t('Canvas tools')}>
          {([['select', MousePointer2Icon, 'Select blocks (V)'], ['hand', HandIcon, 'Move the canvas (H)']] as const).map(([value, icon, label]) => (
            <IconButton key={value} icon={icon} label={t(label)} aria-pressed={tool === value} className={tool === value ? 'bg-primary/15 text-primary hover:bg-primary/20 hover:text-primary' : 'text-muted-foreground'} onClick={() => pick(value)} />
          ))}
          <Separator className="my-0.5" />
          <IconButton icon={PlusIcon} label={t('Zoom in')} onClick={() => void zoomIn()} />
          <IconButton icon={MinusIcon} label={t('Zoom out')} onClick={() => void zoomOut()} />
          <IconButton icon={LayoutGridIcon} label={t('Line up all blocks')} onClick={() => {
            tidy((n) => getInternalNode(n)?.measured.height ?? 200)
            // The blocks have to move before the view can fit them.
            setTimeout(() => void fitView({ padding: '5%', maxZoom: 1, duration: 200 }))
          }} />
          <IconButton icon={MaximizeIcon} label={t('Fit to screen')} onClick={() => void fitView({ padding: '5%', maxZoom: 1 })} />
        </div>
        <div className="absolute bottom-3.5 left-1/2 z-10 flex max-w-[calc(100%-7rem)] -translate-x-1/2 items-center overflow-x-auto rounded-lg border bg-card p-1 shadow-sm" role="toolbar" aria-label={t('Add blocks')}>
          {BLOCKS.map(([kind, label, make]) => { const Icon = BLOCK_ICONS[kind]; return <Button type="button" variant="ghost" key={label} onClick={() => addNode(make(), spot())}><Icon />{t(label)}</Button> })}
          <Button type="button" variant="ghost" onClick={() => setDialog({ type: 'curl' })}><TerminalIcon />{t('Paste cURL')}</Button>
          <Separator orientation="vertical" className="mx-1 my-1.5" />
          <UndoButton />
        </div>
        {nodes.length === 1 && <p className="pointer-events-none absolute inset-x-5 top-6 text-center text-muted-foreground">{t('Add a request from any collection or from the bar below, then drag a line from Start to it.')}</p>}
        </> : <div className="grid h-full place-content-center justify-items-center gap-3 px-5 text-center">
          <Note>{t('No flow is open. Pick a collection, or create a new one.')}</Note>
          <Button type="button" onClick={newCollection}><PlusIcon data-icon="inline-start" />{t('New collection')}</Button>
        </div>}
      </main>
      <Inspector />
      <RunLog />
      <NewCollectionHost />
      {dialog?.type === 'import' && <ImportDialog into={dialog.into} onClose={() => setDialog(null)} />}
      {dialog?.type === 'curl' && <CurlDialog onClose={() => setDialog(null)} onAdd={(d) => addNode(d, spot())} />}
    </div>
  )
}

/** The canvas marks selected items itself, so saved flows have no type for it. */
const isSelected = (item: { selected?: boolean } | object) => 'selected' in item && item.selected === true

const blockName = ({ data }: FlowNode) => (data.kind === 'start' ? '' : data.name)

/** Shown while blocks or lines are selected without the settings panel, which has its own delete button. */
function SelectionBar() {
  const { deleteElements } = useReactFlow()
  const open = useStore((s) => s.selected)
  const nodes = useStore((s) => s.nodes).filter((n) => isSelected(n) && n.type !== 'start')
  const edges = useStore((s) => s.edges).filter(isSelected)
  if (open || !(nodes.length || edges.length)) return null
  const only = nodes.length === 1 ? nodes[0] : undefined
  const clear = () => useStore.setState((s) => ({ nodes: s.nodes.map((n) => ({ ...n, selected: false })), edges: s.edges.map((e) => ({ ...e, selected: false })) }))
  return (
    <div className="absolute top-3.5 left-1/2 z-10 flex max-w-[min(32rem,calc(100%-1.5rem))] -translate-x-1/2 items-center gap-1 rounded-lg border bg-card p-1 pl-3 whitespace-nowrap shadow-sm" role="toolbar" aria-label={t('Selection')}>
      <span role="status" className="mr-1 truncate" title={nodes.map(blockName).join('\n') || undefined}>{only ? <>{only.data.kind === 'request' && <Method name={only.data.request.method} className="mr-1.5" />}{blockName(only)}</> : nodes.length ? t('Blocks selected: %n', { n: nodes.length }) : t('Lines selected: %n', { n: edges.length })}</span>
      <Button type="button" variant="destructive" size="sm" onClick={() => void deleteElements({ nodes, edges })}><Trash2Icon />{t('Delete')}</Button>
      <IconButton icon={XIcon} label={t('Clear selection')} onClick={clear} />
    </div>
  )
}

const UndoButton = () => <IconButton icon={Undo2Icon} label={t('Undo')} disabled={!useStore((s) => s.undo.length)} onClick={undo} />

function CurlDialog({ onClose, onAdd }: { onClose: () => void; onAdd: (d: NodeData) => void }) {
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const submit = (e: FormEvent) => {
    e.preventDefault()
    try {
      const { name, request } = parseCurl(text)
      onAdd(requestNode(name, request))
      onClose()
    } catch (err) { setError(errorMessage(err)) }
  }
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader><DialogTitle>{t('Paste a cURL command')}</DialogTitle><DialogDescription>{t('It becomes a request block on the canvas.')}</DialogDescription></DialogHeader>
        <form className="flex min-w-0 flex-col gap-4" onSubmit={submit}>
          <Labeled label={t('Command')}>{(f) => <Textarea id={f} className={cn(mono, 'max-h-72 min-h-36')} value={text} spellCheck={false} placeholder="curl https://api.example.com/events -H 'Authorization: Bearer …'" onChange={(e) => setText(e.target.value)} />}</Labeled>
          {error && <Problem>{error}</Problem>}
          <DialogFooter><Button type="submit" disabled={!text.trim()}>{t('Add request')}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

const BRANCHES = [
  { value: 'order', text: 'Top to bottom', icon: ListOrderedIcon, hint: 'Finishes each branch before starting the next one down.' },
  { value: 'parallel', text: 'Parallel', icon: GitForkIcon, hint: 'Starts all branches at once. Use it when they don’t depend on each other.' },
] as const
const THEMES = [
  { value: 'system', text: 'System', icon: MonitorIcon },
  { value: 'light', text: 'Light', icon: SunIcon },
  { value: 'dark', text: 'Dark', icon: MoonIcon },
] as const

const SAVING = { saved: 'Saved', saving: 'Saving…', error: 'Not saved' } as const

function TopBar() {
  const { id, running, parallel, saving, edges } = useStore()
  // The order of branches only matters once a port leads to more than one block.
  const branches = new Set(edges.map((e) => `${e.source} ${e.sourceHandle}`)).size < edges.length
  const { theme = 'system', setTheme } = useTheme()
  const lang = useLang((s) => s.lang)
  const [agent, setAgent] = useState(false)
  return (
    <header className="col-span-full flex flex-wrap items-center gap-2 border-b bg-background px-3 py-2">
      <h1 className="mr-2 flex items-center gap-2 text-[15px] font-semibold"><Logo className="size-6" />Flowprobe</h1>
      <span className={cn('text-xs text-muted-foreground max-[1100px]:hidden', saving === 'error' && 'text-destructive')}>{id && t(SAVING[saving])}</span>
      <span className="flex-1" />
      {branches && <IconChoice label={t('Branches')} value={parallel ? 'parallel' : 'order'} options={BRANCHES.map((o) => ({ ...o, text: t(o.text), hint: t(o.hint) }))} onChange={(v) => useStore.setState({ parallel: v === 'parallel' })} />}
      <IconButton icon={SparklesIcon} label={t('Set up a flow with an AI agent')} variant="outline" size="icon" className="" onClick={() => setAgent(true)} />
      <IconChoice<string> label={t('Theme')} value={theme} options={THEMES.map((o) => ({ ...o, text: t(o.text) }))} onChange={setTheme} />
      <IconChoice<Lang> label={t('Language')} icon={LanguagesIcon} value={lang} options={[{ value: 'en', text: 'English' }, { value: 'km', text: 'ខ្មែរ' }]} onChange={setLang} />
      <EnvironmentSwitch />
      {!running && <DataRunButton />}
      {running
        ? <Button type="button" onClick={() => running.abort()}><SquareIcon className="fill-current" />{t('Stop')}</Button>
        : <Button type="button" title="Ctrl+Enter" disabled={!id} onClick={() => void run()}><PlayIcon className="fill-current" />{t('Run flow')}</Button>}
      {agent && <AgentDialog onClose={() => setAgent(false)} />}
    </header>
  )
}

function RunLog() {
  const { steps, summary, rows, row, rowCount, viewing, runId, running, nodes, variables, globals } = useStore()
  const [open, setOpen] = useState(true)
  if (!steps.length && !summary && !rows) return null
  const count = (status: 'fail' | 'success') => (rows ? rows.filter((r) => r.status === (status === 'fail' ? 'failed' : 'passed')).length : steps.filter((s) => s.status === status).length)
  const error = rows ? rows[row]?.error : summary?.error
  const total = nodes.filter((n) => n.type !== 'start').length
  const reached = new Set(steps.filter((s) => !s.inside).map((s) => s.nodeId)).size
  const [label, color] = STATUS[running ? 'running' : (summary?.status ?? 'passed')]
  const isSecret = (key: string) => SENSITIVE.test(key) || [...variables, ...globals].some((v) => v.key === key && v.secret)
  const pick = (s: Step) => {
    const id = (s.inside ?? s).nodeId
    if (nodes.some((n) => n.id === id)) useStore.setState({ selected: id, openStep: s.inside ? s.id : null, nodes: nodes.map((n) => ({ ...n, selected: n.id === id })) })
  }
  return (
    <section aria-label={t('Run results')} data-testid="log" className="row-start-5 flex max-h-[230px] min-h-0 flex-col border-t bg-background min-[761px]:col-start-2 min-[761px]:row-start-4">
      <header className="flex flex-wrap items-center gap-2.5 px-2.5 py-1">
        <Button type="button" variant="ghost" size="sm" aria-expanded={open} className="aria-expanded:bg-transparent" onClick={() => setOpen(!open)}><ChevronRightIcon className={cn(open && 'rotate-90')} /><b className={cn('font-semibold', color)}>{t(label)}</b></Button>
        <span>{rows && `${running ? t('Row %n of %total', { n: Math.min(row + 1, rowCount), total: rowCount }) : t('Rows: %n', { n: rowCount })} · `}{[count('fail') && t('%n failed', { n: count('fail') }), t('%n passed', { n: count('success') }), !viewing && !rows && reached < total && t('%n not reached', { n: total - reached })].filter(Boolean).join(', ')}{summary && !running ? ` · ${ms(summary.durationMs)}` : ''}{summary?.environment && !running ? ` · ${summary.environment}` : ''}</span>
        {viewing && <span className="text-muted-foreground">{t('From %date', { date: dateTime(viewing.startedAt) })}</span>}
        <span className="flex-1" />
        {runId && !running && <span className="flex items-center">{t('Report:')}{(['html', 'junit', 'json'] as const).map((f) => <Button key={f} asChild variant="link" size="sm" className="px-1.5 text-foreground"><a href={`/api/runs/${runId}/report?format=${f}`}>{{ html: 'HTML', junit: 'JUnit', json: 'JSON' }[f]}</a></Button>)}</span>}
        {!running && <IconButton icon={XIcon} label={t('Clear results')} onClick={closeRun} />}
      </header>
      {open && <>
        {error && <div className="px-3.5 pb-2"><Problem>{error}</Problem></div>}
        <div className="flex min-h-0 border-t">
        {rows && rows.length > 0 && <ol aria-label={t('Rows')} className="w-2/5 max-w-72 shrink-0 overflow-y-auto border-r py-0.5">{rows.map((r, i) => (
          <li key={i}>
            <button type="button" aria-pressed={row === i} disabled={Boolean(running)} className={cn('grid w-full grid-cols-[14px_auto_minmax(0,1fr)] gap-1.5 px-3.5 py-1 text-left tabular-nums outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset', row === i && 'bg-muted')} onClick={() => showRow(i)}>
              <b className={r.status === 'passed' ? 'text-success' : r.status === 'failed' ? 'text-destructive' : ''}>{r.status === 'passed' ? '✓' : '✗'}</b>
              <span>{i + 1}</span>
              <span className="truncate text-muted-foreground">{Object.entries(r.values).map(([k, v]) => (isSecret(k) ? '••••••' : typeof v === 'string' ? v : JSON.stringify(v))).join(', ')}</span>
            </button>
          </li>
        ))}</ol>}
        <ol className="min-w-0 flex-1 overflow-y-auto py-0.5">{steps.map((s) => (
          <li key={s.id}>
            <button type="button" className="grid w-full grid-cols-[14px_minmax(120px,auto)_minmax(0,1fr)_36px_70px] gap-1.5 px-3.5 py-1 text-left tabular-nums outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset" onClick={() => pick(s)}>
              <b className={{ running: 'text-primary', fail: 'text-destructive', success: 'text-success' }[s.status]}>{{ running: '•', fail: '✗', success: '✓' }[s.status]}</b>
              <span>{s.inside && <span className="text-muted-foreground">{s.inside.path.join(' › ')} › </span>}{s.name}{s.iteration ? ` [${s.iteration}]` : ''}</span>
              <span className={cn('truncate', s.status === 'fail' ? 'text-destructive' : 'text-muted-foreground')}>{s.status === 'running' && s.detail ? s.detail : s.error ?? s.checks?.find((c) => !c.ok)?.label ?? s.detail ?? ''}</span>
              <span>{s.response?.status ?? ''}</span><span className="text-right">{s.status === 'running' ? '' : ms(s.durationMs)}</span>
            </button>
          </li>
        ))}</ol>
        </div>
      </>}
    </section>
  )
}
