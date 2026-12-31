import { BracesIcon, CircleAlertIcon, FolderTreeIcon, GlobeIcon, HistoryIcon, LockIcon, LockOpenIcon, PanelLeftCloseIcon, PanelLeftOpenIcon, PlusIcon, Trash2Icon, type LucideIcon } from 'lucide-react'
import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { envValue, forEnvironment, hasValue, setEnvValue } from '../shared/environments.ts'
import { providedVariables, usedVariables } from '../shared/template.ts'
import type { Variable } from '../shared/types.ts'
import { uid } from '../shared/util.ts'
import { api } from './api.ts'
import { IconButton, Note, ResizeHandle, STATUS, confirmAction, mono, ms } from './controls.tsx'
import { CollectionList, type ListProps } from './Collections.tsx'
import { dateTime, t, type Key } from './i18n.ts'
import { attempt, openRun, refreshRuns, useAllVariables, useStore } from './store.ts'

const pane = 'flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto border-t p-3'
const rowButton = 'h-auto w-full justify-start px-1.5 py-1.5 text-left font-normal whitespace-normal'

const TABS: [string, Key, LucideIcon][] = [['collections', 'Collections', FolderTreeIcon], ['variables', 'Variables', BracesIcon], ['history', 'History', HistoryIcon]]
const motion = 'duration-250 ease-in-out motion-reduce:transition-none'
const COLLAPSED = 'flowprobe-sidebar-collapsed'
const TAB = 'flowprobe-sidebar-tab'
const WIDTH = 'flowprobe-sidebar-width'
const [NARROWEST, NORMAL, WIDEST] = [200, 264, 600]
const widest = () => Math.max(NARROWEST, Math.min(WIDEST, Math.round(window.innerWidth / 2)))

/** Collapsed, it keeps only the icons. Choosing one opens the sidebar on that tab. */
export function Sidebar(props: ListProps) {
  const [tab, setTab] = useState(() => TABS.find(([x]) => x === localStorage.getItem(TAB))?.[0] ?? 'collections')
  const [open, setOpen] = useState(() => localStorage.getItem(COLLAPSED) !== 'true')
  const [width, setWidth] = useState(() => Number(localStorage.getItem(WIDTH)) || NORMAL)
  const [dragging, setDragging] = useState(false)
  const resize = (x: number) => {
    setWidth(x)
    localStorage.setItem(WIDTH, String(x))
  }
  const show = (next: boolean) => {
    setOpen(next)
    localStorage.setItem(COLLAPSED, String(!next))
  }
  // The settings panel uses this to leave room for the canvas.
  useLayoutEffect(() => document.documentElement.style.setProperty('--library', open ? `min(${width}px, 50vw)` : '3rem'), [open, width])
  return <>
    <aside aria-label={t('Library')} style={{ '--width': `min(${width}px, 50vw)` } as CSSProperties} className={cn('row-start-2 flex min-h-0 flex-col overflow-hidden border-b bg-background transition-[width,height]', motion, dragging && 'transition-none', 'min-[761px]:col-start-1 min-[761px]:row-[2/5] min-[761px]:h-auto min-[761px]:border-r min-[761px]:border-b-0', open ? 'h-[32vh] min-[761px]:w-(--width)' : 'h-[43px] min-[761px]:w-12')}>
      <Tabs value={tab} onValueChange={(x) => { setTab(x); localStorage.setItem(TAB, x) }} className="min-h-0 flex-1 gap-0">
        {/* Each icon is placed by its own offset, so it can glide between the row and the column. */}
        <div className={cn('relative h-[42px] shrink-0 transition-[height]', motion, !open && 'min-[761px]:h-[152px]')}>
          <TabsList variant="line" className="absolute inset-0 block h-auto! w-full p-0">
            {TABS.map(([value, label, Icon], i) => (
              <Tooltip key={value}>
                {/* The span keeps the tooltip's open state from replacing the tab's selected state. */}
                <TooltipTrigger asChild><span style={{ '--row': `${8 + i * 40}px`, '--column': `${40 + i * 36}px` } as CSSProperties} className={cn('absolute top-0 left-0 flex h-8 w-9 translate-x-(--row) translate-y-1 transition-[translate]', motion, !open && 'min-[761px]:translate-x-[5px] min-[761px]:translate-y-(--column)')}>
                  <TabsTrigger value={value} aria-label={t(label)} onClick={() => { if (!open) show(true) }} className={cn('h-full px-0', !open && 'after:opacity-0!')}><Icon /></TabsTrigger>
                </span></TooltipTrigger>
                <TooltipContent side={open ? 'bottom' : 'right'}>{t(label)}</TooltipContent>
              </Tooltip>
            ))}
          </TabsList>
          <IconButton icon={open ? PanelLeftCloseIcon : PanelLeftOpenIcon} label={open ? t('Collapse sidebar') : t('Expand sidebar')} aria-expanded={open} className="absolute top-1 right-2 text-muted-foreground aria-expanded:bg-transparent aria-expanded:hover:bg-muted" onClick={() => show(!open)} />
        </div>
        {/* Fixed width, so the text is covered instead of rewrapping while the sidebar narrows. */}
        <div inert={!open} className={cn('flex min-h-0 flex-1 flex-col transition-opacity min-[761px]:w-[calc(var(--width)-1px)]', motion, !open && 'opacity-0')}>
          <TabsContent value="collections" className={pane}><CollectionList {...props} /></TabsContent>
          <TabsContent value="variables" className={pane}><Variables /></TabsContent>
          <TabsContent value="history" className={pane}><History /></TabsContent>
        </div>
      </Tabs>
    </aside>
    {/* Sits across the edge, so it does not cover the scrollbar. */}
    {open && <ResizeHandle label={t('Resize sidebar')} width={width} normal={NORMAL} min={NARROWEST} max={widest} onResize={resize} onDragging={setDragging} toWidth={(x) => x}
      className="col-start-1 row-[2/5] translate-x-full justify-self-end" />}
  </>
}

const bare = cn(mono, 'h-7 rounded-md border-0 px-1.5 shadow-none dark:bg-transparent')

/** The variables of the open collection, and the global ones that every collection shares. */
function Variables() {
  const [scope, setScope] = useState('own')
  const environment = useStore((s) => s.environments.find((e) => e.id === s.environment)?.name)
  return <>
    <Tabs value={scope} onValueChange={setScope} className="shrink-0">
      <TabsList className="w-full"><TabsTrigger value="own">{t('Collection')}</TabsTrigger><TabsTrigger value="global">{t('Global')}</TabsTrigger></TabsList>
    </Tabs>
    {environment && <p role="status" className="rounded-md bg-primary/10 px-2 py-1.5 text-xs wrap-anywhere">{t('These are the values for %name. Where one is empty, the default value is used.', { name: environment })}</p>}
    {scope === 'own' ? <OwnVariables onGlobal={() => setScope('global')} /> : <GlobalVariables />}
  </>
}

function OwnVariables({ onGlobal }: { onGlobal: () => void }) {
  const id = useStore((s) => s.id)
  const name = useStore((s) => s.name)
  const variables = useStore((s) => s.variables)
  const globals = useStore((s) => s.globals)
  const nodes = useStore((s) => s.nodes)
  const environment = useStore((s) => s.environment)
  const all = useAllVariables()
  if (!id) return <Note>{t('Open a flow first.')}</Note>
  const used = [...new Set(nodes.flatMap((n) => usedVariables(n.data)))]
  const provided = providedVariables({ nodes, variables: all })
  const listed = new Set(variables.map((v) => v.key))
  const shared = new Set(forEnvironment(globals, environment).filter((g) => g.value !== '').map((g) => g.key))
  const needed = (key: string) => used.includes(key) && !provided.has(key)
  // Variables that blocks use but nobody added. Typing a value adds them under the same id, which keeps the focus.
  const absent: Variable[] = used.filter((key) => needed(key) && !listed.has(key)).map((key) => {
    let id = `var-${key}`
    while (variables.some((v) => v.id === id)) id += '-'
    return { id, key, value: '', secret: /password|secret|token|key/i.test(key) }
  })
  const filled = new Set(forEnvironment(variables, environment).filter((v) => v.value !== '').map((v) => v.key))
  const fromGlobal = used.filter((key) => shared.has(key) && !filled.has(key))
  const share = (v: Variable) => useStore.setState({ variables: variables.filter((x) => x.id !== v.id), globals: [...globals.filter((g) => g.key !== v.key), { ...v, id: uid() }] })
  return <>
    <Note>{t('Only %name can use these. Write them as {{name}} in any field.', { name })}</Note>
    {fromGlobal.length > 0 && <button type="button" className="rounded-sm text-left text-xs wrap-anywhere text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring" onClick={onGlobal}>{t('From Global:')} <span className="font-mono text-variable">{fromGlobal.join(', ')}</span></button>}
    <VariableList variables={variables} absent={absent} needed={needed} onChange={(list) => useStore.setState({ variables: list })}
      hint={(v) => shared.has(v.key) && (filled.has(v.key) ? t('Used instead of the global value') : t('Empty, so the global value is used'))}
      action={(v) => !shared.has(v.key) && <IconButton icon={GlobeIcon} label={t('Make global, so every collection can use it')} className="text-muted-foreground" disabled={!v.key || !variables.includes(v)} onClick={() => share(v)} />} />
  </>
}

function GlobalVariables() {
  const globals = useStore((s) => s.globals)
  return <>
    <Note>{t('Every collection can use these. If a collection has its own variable with the same name, that one is used there.')}</Note>
    <VariableList variables={globals} onChange={(list) => useStore.setState({ globals: list })}
      confirmRemove={(name) => confirmAction({ title: t('Delete %name?', { name }), body: t('Every collection that uses this global variable loses its value. This cannot be undone.'), action: t('Delete variable') })} />
  </>
}

type VariableListProps = {
  variables: Variable[]
  onChange: (list: Variable[]) => void
  /** Rows for variables that are used but not added yet. */
  absent?: Variable[]
  needed?: (key: string) => boolean
  hint?: (v: Variable) => string | false
  action?: (v: Variable) => ReactNode
  confirmRemove?: (name: string) => Promise<boolean>
}
function VariableList({ variables, onChange, absent = [], needed = () => false, hint, action, confirmRemove }: VariableListProps) {
  const list = useRef<HTMLUListElement>(null)
  const environment = useStore((s) => s.environment)
  const empty = absent.length + variables.filter((v) => needed(v.key)).length
  const edit = (v: Variable, change: Partial<Variable>) => onChange(variables.some((x) => x.id === v.id) ? variables.map((x) => (x.id === v.id ? { ...x, ...change } : x)) : [...variables, { ...v, ...change }])
  const focus = (selector: string) => list.current?.querySelector<HTMLInputElement>(selector)?.focus()
  const add = () => {
    if (variables.every((v) => v.key)) flushSync(() => onChange([...variables, { id: uid(), key: '', value: '', secret: false }]))
    focus('[data-name=""]')
  }
  const remove = async (v: Variable) => {
    if (v.key && hasValue(v) && confirmRemove && !(await confirmRemove(v.key))) return
    onChange(variables.filter((x) => x.id !== v.id))
  }
  return <>
    {empty > 0 && <Button type="button" variant="outline" size="sm" className="justify-start text-destructive hover:text-destructive" onClick={() => focus('[data-empty]')}><CircleAlertIcon />{t('%n without a value', { n: empty })}</Button>}
    {variables.length + absent.length > 0 && <ul ref={list} className="divide-y rounded-lg border bg-card">
      {[...variables, ...absent].map((v) => {
        const name = v.key || t('variable')
        const isAbsent = !variables.includes(v)
        const value = environment ? envValue(v, environment) : v.value
        const isEmpty = !value && needed(v.key)
        const fallback = environment && v.value ? t('Default: %value', { value: v.secret ? '••••••' : v.value }) : ''
        const note = hint?.(v)
        return (
          <li key={v.id} className="p-1">
            <div className="flex items-center">
              <Input className={cn(bare, 'w-0 flex-1 font-semibold', needed(v.key) ? 'text-destructive' : 'text-variable')} data-name={v.key} value={v.key} readOnly={isAbsent} aria-label={t('Variable name')} placeholder={t('name')} spellCheck={false} onChange={(e) => edit(v, { key: e.target.value.trim() })} />
              {action?.(v)}
              <IconButton icon={v.secret ? LockIcon : LockOpenIcon} label={v.secret ? t('Secret: hidden here, in history, reports and exports. Click to stop hiding it') : t('Hide the value as a secret')} className={v.secret ? 'text-primary' : 'text-muted-foreground'} disabled={isAbsent} onClick={() => edit(v, { secret: !v.secret })} />
              <IconButton icon={Trash2Icon} label={t('Remove %name', { name })} className="text-muted-foreground" disabled={isAbsent} onClick={() => void remove(v)} />
            </div>
            <Input className={cn(bare, isEmpty && 'placeholder:text-destructive')} data-empty={isEmpty || undefined} value={value} type={v.secret ? 'password' : 'text'} autoComplete="off" aria-label={t('Value of %name', { name })} placeholder={isEmpty ? t('Enter a value') : fallback || t('value')} spellCheck={false} onChange={(e) => edit(v, environment ? { values: setEnvValue(v, environment, e.target.value).values } : { value: e.target.value })} />
            {note && <p className="px-1.5 pb-1 text-xs text-muted-foreground">{note}</p>}
          </li>
        )
      })}
    </ul>}
    <Button type="button" variant="outline" size="sm" onClick={add}><PlusIcon />{t('Add variable')}</Button>
  </>
}

function History() {
  const runs = useStore((s) => s.runs)
  const viewing = useStore((s) => s.viewing?.id)
  const id = useStore((s) => s.id)
  const clear = async () => {
    if (!(await confirmAction({ title: t('Clear run history?'), body: t('This deletes every saved run of this flow and the last response of each block. It cannot be undone.'), action: t('Clear history') }))) return
    await api.clearRuns(id)
    useStore.setState({ lastSent: {} })
    await refreshRuns()
  }
  if (!id) return <Note>{t('Open a flow first.')}</Note>
  if (!runs.length) return <Note>{t('Runs of this flow appear here. The last 100 are kept.')}</Note>
  return <>
    <div className="flex flex-col gap-0.5">{runs.map((r) => (
      <Button type="button" variant="ghost" key={r.id} className={cn(rowButton, 'flex-col items-start gap-0.5 px-2', viewing === r.id && 'bg-muted')} aria-pressed={viewing === r.id} onClick={() => void attempt(() => openRun(r))}>
        <span><b className={cn('font-semibold', STATUS[r.status][1])}>{t(STATUS[r.status][0])}</b> {ms(r.durationMs)}{r.trigger === 'cli' ? ' · CLI' : ''}{r.environment ? ` · ${r.environment}` : ''}{r.rows ? ` · ${t('Rows: %n', { n: r.rows })}` : ''}</span>
        <time className="text-xs text-muted-foreground" dateTime={r.startedAt}>{dateTime(r.startedAt)}</time>
      </Button>
    ))}</div>
    <Button type="button" variant="ghost" size="sm" className="self-start text-muted-foreground" onClick={() => void attempt(clear)}><Trash2Icon />{t('Clear history')}</Button>
  </>
}
