import { ChevronRightIcon, CircleCheckIcon, CircleStopIcon, CircleXIcon, EllipsisIcon, LoaderCircleIcon, PaperclipIcon, PlusIcon, WorkflowIcon, XIcon } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { create } from 'zustand'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import type { Collection, FlowInfo, ImportedOp } from '../shared/types.ts'
import { hasSource, inFolder, type LibraryEdit } from '../shared/library.ts'
import { folderPath } from '../shared/util.ts'
import { api } from './api.ts'
import { IconButton, Labeled, Method, Note, STATUS, confirmAction } from './controls.tsx'
import { t, type Key } from './i18n.ts'
import { addFlow, attempt, blocksFor, closeTab, duplicateFlow, flushAll, isRunning, loadLinks, moveFlow, moveFolder, moveTab, notify, openFlow, removeFlow, renameFlow, useStore, editCollection } from './store.ts'
import { BRANCH, Tree, toTree, useFolding } from './Tree.tsx'

type Named = { id: string; name: string }
const useNewCollection = create(() => ({ open: false }))
/** Asks for a name. The collection and its flow are created only after that. */
export const newCollection = () => useNewCollection.setState({ open: true })
export const exportFile = (id: string) => void attempt(async () => { await flushAll(id); location.href = `/api/flows/${id}/export` })
export const deleteCollection = (flow: Named) => void attempt(async () => {
  const { usedBy } = await loadLinks(flow.id)
  const used = usedBy.length ? ` ${t('These flows run it, and will fail: %list.', { list: usedBy.join(', ') })}` : ''
  if (!(await confirmAction({ title: t('Delete %name?', { name: flow.name }), body: t('This deletes its requests, its flow and its run history, and cannot be undone. Blocks in other flows stay.') + used, action: t('Delete collection') }))) return
  await removeFlow(flow.id)
  notify(t('Deleted %name.', { name: flow.name }))
})

function NameDialog({ title, description, label, value = '', action, onSave, onClose }: {
  title: string; description: string; label: string; value?: string; action: string; onSave: (name: string) => Promise<unknown>; onClose: () => void
}) {
  const [name, setName] = useState(value)
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent>
        <DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>{description}</DialogDescription></DialogHeader>
        <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void attempt(() => onSave(name.trim())); onClose() }}>
          <Labeled label={label}>{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} />}</Labeled>
          <DialogFooter><Button type="submit" disabled={!name.trim()}>{action}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
export const RenameCollection = ({ flow, onClose }: { flow: Named; onClose: () => void }) => (
  <NameDialog title={t('Rename collection')} description={t('The command line can run a flow by this name.')} label={t('Name')} value={flow.name} action={t('Rename')} onSave={(name) => renameFlow(flow.id, name)} onClose={onClose} />
)

export const NewCollectionHost = () => useNewCollection((s) => s.open) && (
  <NameDialog title={t('New collection')} description={t('It starts without requests. Its flow gets the same name.')} label={t('Name')} action={t('Create collection')} onSave={(name) => addFlow(() => api.createFlow(name))} onClose={() => useNewCollection.setState({ open: false })} />
)

const LAST = { passed: CircleCheckIcon, failed: CircleXIcon, stopped: CircleStopIcon }
/** Shows a run in progress, or else how the last one ended. */
function FlowStatus({ flow }: { flow: FlowInfo }) {
  const running = useStore(isRunning(flow.id))
  const status = running ? 'running' : flow.lastRun
  if (!status) return <WorkflowIcon role="img" aria-label={t('Not run yet')} className="size-4 shrink-0 text-muted-foreground" />
  const Icon = status === 'running' ? LoaderCircleIcon : LAST[status]
  const [label, color] = STATUS[status]
  return <Icon role="img" aria-label={running ? t(label) : t('Last run: %detail', { detail: t(label) })} className={cn('size-4 shrink-0', color, running && 'motion-safe:animate-spin')} />
}

/** The open flows, above the canvas. */
export function FlowTabs() {
  const tabs = useStore((s) => s.tabs)
  const flows = useStore((s) => s.flows)
  const active = useStore((s) => s.id)
  const dragged = useRef('')
  const current = useRef<HTMLLIElement>(null)
  useEffect(() => { void current.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' }) }, [active])
  return (
    <nav aria-label={t('Open flows')} className="row-start-3 flex h-[37px] min-w-0 items-center border-b bg-background min-[761px]:col-[2/4] min-[761px]:row-start-2">
      <ul className="flex h-full min-w-0 overflow-x-auto [scrollbar-width:none]">
        {tabs.map((id) => {
          const flow = flows.find((f) => f.id === id)
          if (!flow) return null
          const on = id === active
          return (
            <li key={id} ref={on ? current : undefined} draggable
              className={cn('group relative flex w-48 min-w-28 shrink items-center border-r pr-1 hover:bg-muted', on ? 'bg-muted/60 after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:bg-primary' : 'text-muted-foreground')}
              onDragStart={(e) => { dragged.current = id; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('application/flowprobe-tab', id) }}
              onDragOver={(e) => { if (dragged.current) { e.preventDefault(); moveTab(dragged.current, id) } }}
              onDragEnd={() => { dragged.current = '' }}
              onMouseDown={(e) => { if (e.button === 1) e.preventDefault() }}
              onAuxClick={(e) => { if (e.button === 1) void attempt(() => closeTab(id)) }}>
              <button type="button" aria-current={on || undefined} title={flow.name} onClick={() => void attempt(() => openFlow(id))}
                className="flex h-full min-w-0 flex-1 items-center gap-1.5 pl-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
                <FlowStatus flow={flow} /><span className={cn('truncate', on && 'font-medium')}>{flow.name}</span>
              </button>
              <Button type="button" variant="ghost" size="icon-xs" aria-label={t('Close %name', { name: flow.name })} title={t('Close %name', { name: flow.name })} onClick={() => void attempt(() => closeTab(id))}
                className={cn('text-muted-foreground', !on && 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100')}><XIcon /></Button>
            </li>
          )
        })}
      </ul>
      <IconButton icon={PlusIcon} label={t('New collection')} className="mx-1 shrink-0 text-muted-foreground" onClick={newCollection} />
    </nav>
  )
}

const Menu = ({ name, children }: { name: string; children: ReactNode }) => (
  <DropdownMenu>
    <DropdownMenuTrigger asChild><Button type="button" variant="ghost" size="icon-sm" aria-label={t('Actions for %name', { name })} title={t('Actions for %name', { name })} className="shrink-0 text-muted-foreground"><EllipsisIcon /></Button></DropdownMenuTrigger>
    <DropdownMenuContent align="end" className="w-48">{children}</DropdownMenuContent>
  </DropdownMenu>
)

const MoveTo = ({ folders, root, onMove, onNew }: { folders: string[]; root: boolean; onMove: (folder: string) => void; onNew: () => void }) => (
  <DropdownMenuSub>
    <DropdownMenuSubTrigger>{t('Move to folder')}</DropdownMenuSubTrigger>
    <DropdownMenuSubContent className="max-h-[50vh] max-w-64 overflow-y-auto">
      {folders.map((x) => <DropdownMenuItem key={x} onSelect={() => onMove(x)}><span className="truncate">{x}</span></DropdownMenuItem>)}
      {root && <DropdownMenuItem onSelect={() => onMove('')}>{t('No folder')}</DropdownMenuItem>}
      <DropdownMenuItem onSelect={onNew}>{t('New folder…')}</DropdownMenuItem>
    </DropdownMenuSubContent>
  </DropdownMenuSub>
)
const parentOf = (path: string) => path.split(' / ').slice(0, -1).join(' / ')
const lastOf = (path: string) => path.split(' / ').at(-1)!
/** Every folder in use, with the ones around it. */
const foldersOf = (paths: string[]) => {
  const all = new Set<string>()
  for (let p of paths) for (; p; p = parentOf(p)) all.add(p)
  return [...all].sort((a, b) => a.localeCompare(b))
}

type Asking = { type: 'rename' | 'folder'; flow: FlowInfo } | { type: 'renameFolder'; path: string }
  | { type: 'edit'; title: Key; hint: string; label: Key; value?: string; action: Key; save: (text: string) => Promise<unknown> }

export type ListProps = { onImport: (into?: Collection) => void; onAdd: (c: Collection, op: ImportedOp) => void; /** Shows the request in the flow, and adds it only when it is not there yet. */ onOpen: (c: Collection, op: ImportedOp) => void }

/** Every collection with its requests. Clicking its name opens its flow. Requests can go into any open flow. */
export function CollectionList({ onImport, onAdd, onOpen }: ListProps) {
  const flows = useStore((s) => s.flows)
  const collections = useStore((s) => s.collections)
  const active = useStore((s) => s.id)
  const [filter, setFilter] = useState('')
  const [asking, setAsking] = useState<Asking | null>(null)
  const q = filter.trim().toLowerCase()
  const folding = useFolding(Boolean(q))
  const has = (text: string) => text.toLowerCase().includes(q)
  const shown = flows.flatMap((f) => {
    const c = collections.find((x) => x.id === f.collectionId)
    if (!c) return []
    // A match on the collection itself shows all of its requests.
    const ops = has(`${f.name} ${f.folder}`) ? c.ops : c.ops.filter((o) => has(`${o.request.method} ${o.name} ${o.request.url} ${o.folder}`))
    return ops.length || has(`${f.name} ${f.folder}`) ? [{ ...f, c, ops }] : []
  })
  const folders = foldersOf(flows.map((f) => f.folder))
  const folderHint = t('Use / to put a folder inside another, as in Orders / Admin.')
  const item = (label: Key, act: () => void) => <DropdownMenuItem onSelect={act}>{t(label)}</DropdownMenuItem>
  const close = () => setAsking(null)

  const edit = (c: Collection, change: LibraryEdit) => void attempt(() => editCollection(c.id, change))
  const askFolder = (save: (folder: string) => Promise<unknown>) => setAsking({ type: 'edit', title: 'Move to a new folder', hint: folderHint, label: 'Folder name', action: 'Move', save })
  const confirmDelete = async (c: Collection, title: string, action: Key, change: LibraryEdit) => {
    if (await confirmAction({ title, body: t('Blocks already in your flows stay. To undo this, choose “Restore deleted requests” in the collection’s menu.'), action: t(action) })) edit(c, change)
  }
  const requestFolder = (c: Collection, path: string) => {
    const inside = c.ops.filter((o) => inFolder(o.folder, path))
    const move = (to: string) => editCollection(c.id, { do: 'moveFolder', from: path, to: `${to} / ${lastOf(path)}` })
    return (
      <Menu name={lastOf(path)}>
        {item('Add all to flow', () => {
          const missing = inside.filter((o) => !blocksFor(c, o).length)
          if (!missing.length) notify(t('These requests are already in this flow.'))
          for (const o of missing) onAdd(c, o)
        })}
        <DropdownMenuSeparator />
        {item('Rename', () => setAsking({ type: 'edit', title: 'Rename folder', label: 'Folder name', hint: folderHint, value: path, action: 'Rename', save: async (x) => { if (folderPath(x)) await editCollection(c.id, { do: 'moveFolder', from: path, to: x }) } }))}
        {item('Duplicate', () => edit(c, { do: 'duplicateFolder', from: path }))}
        <MoveTo folders={foldersOf(c.ops.map((o) => o.folder)).filter((x) => x !== parentOf(path) && !inFolder(x, path))} root={Boolean(parentOf(path))} onMove={(x) => void attempt(() => move(x))} onNew={() => askFolder(move)} />
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onSelect={() => void confirmDelete(c, t('Delete %name and its %n requests?', { name: lastOf(path), n: inside.length }), 'Delete folder', { do: 'deleteFolder', from: path })}>{t('Delete folder')}</DropdownMenuItem>
      </Menu>
    )
  }

  const request = (c: Collection, o: ImportedOp) => (
    <li key={o.opKey} className="flex items-center">
      <Button type="button" variant="ghost" size="sm" className="w-0 flex-1 justify-start gap-1.5 px-1.5 font-normal" title={`${o.name}\n${t('Click to add it or show its block. Drag it onto the canvas to add it again.')}`} draggable
        onDragStart={(e) => e.dataTransfer.setData('application/flowprobe', JSON.stringify([c.id, o.opKey]))} onClick={() => onOpen(c, o)}>
        <Method name={o.request.method} className="w-11 shrink-0 text-left" /><span className="truncate">{o.name}</span>
      </Button>
      <Menu name={o.name}>
        {item('Add to flow', () => onAdd(c, o))}
        <DropdownMenuSeparator />
        {item('Rename', () => setAsking({ type: 'edit', title: 'Rename request', label: 'Name', hint: t('Blocks already in your flows keep their name.'), value: o.name, action: 'Rename', save: (name) => editCollection(c.id, { do: 'rename', key: o.opKey, name }) }))}
        {item('Duplicate', () => edit(c, { do: 'duplicate', key: o.opKey }))}
        <MoveTo folders={foldersOf(c.ops.map((x) => x.folder)).filter((x) => x !== o.folder)} root={Boolean(o.folder)} onMove={(folder) => edit(c, { do: 'move', key: o.opKey, folder })} onNew={() => askFolder((folder) => editCollection(c.id, { do: 'move', key: o.opKey, folder }))} />
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onSelect={() => void confirmDelete(c, t('Delete %name?', { name: o.name }), 'Delete request', { do: 'delete', key: o.opKey })}>{t('Delete request')}</DropdownMenuItem>
      </Menu>
    </li>
  )
  const row = ({ c, ops, ...f }: (typeof shown)[number]) => {
    const open = folding.isOpen(c.id)
    return (
      <li key={f.id}>
        <div className={cn('flex items-center rounded-md', f.id === active && 'bg-muted')}>
          <Button type="button" variant="ghost" size="icon-xs" aria-expanded={open} aria-label={t('Requests in %name', { name: f.name })} className="shrink-0 text-muted-foreground aria-expanded:bg-transparent" onClick={() => folding.toggle(c.id)}>
            <ChevronRightIcon className={cn(open && 'rotate-90')} />
          </Button>
          <Button type="button" variant="ghost" size="sm" aria-current={f.id === active || undefined} title={f.name} className="w-0 flex-1 justify-start gap-1.5 px-1" onClick={() => void attempt(() => openFlow(f.id))}>
            <FlowStatus flow={f} /><span className="truncate">{f.name}</span>
          </Button>
          <Menu name={f.name}>
            {item(hasSource(c) ? 'Sync with source' : 'Import requests', () => onImport(c))}
            {Boolean(c.deleted?.length) && item('Restore deleted requests', () => edit(c, { do: 'restore' }))}
            {(c.skipSpec || c.ops.some((o) => o.responses)) && <DropdownMenuCheckboxItem checked={!c.skipSpec} onCheckedChange={(on) => edit(c, { do: 'checkSpec', on })}>{t('Check responses against the API spec')}</DropdownMenuCheckboxItem>}
            <DropdownMenuSeparator />
            {item('Rename', () => setAsking({ type: 'rename', flow: f }))}
            {item('Duplicate', () => void attempt(() => duplicateFlow(f.id)))}
            <MoveTo folders={folders.filter((x) => x !== f.folder)} root={Boolean(f.folder)} onMove={(x) => void attempt(() => moveFlow(f.id, x))} onNew={() => setAsking({ type: 'folder', flow: f })} />
            {item('Export flow file', () => exportFile(f.id))}
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={() => deleteCollection(f)}>{t('Delete collection')}</DropdownMenuItem>
          </Menu>
        </div>
        {open && (ops.length
          ? <Tree folder={toTree(ops)} prefix={c.id} folding={folding} item={(o) => request(c, o)} actions={(x) => requestFolder(c, x.path)} className={BRANCH} />
          : <p className={cn(BRANCH, 'py-1 pl-3 text-xs text-muted-foreground')}>{t('No requests yet')}</p>)}
      </li>
    )
  }
  return <>
    <div className="flex gap-2">
      <Button type="button" variant="outline" className="flex-1" onClick={newCollection}><PlusIcon data-icon="inline-start" />{t('New')}</Button>
      <Button type="button" variant="outline" className="flex-1" onClick={() => onImport()}><PaperclipIcon data-icon="inline-start" />{t('Import')}</Button>
    </div>
    {flows.length > 0 && <Input type="search" className="shrink-0" value={filter} placeholder={t('Find a collection or request')} aria-label={t('Find a collection or request')} onChange={(e) => setFilter(e.target.value)} />}
    <Tree folder={toTree(shown)} prefix="flows" folding={folding} item={row} actions={(f) => (
      <Menu name={f.name}>
        {item('Rename folder', () => setAsking({ type: 'renameFolder', path: f.path }))}
        {item('Remove folder, keep collections', () => void attempt(() => moveFolder(f.path, parentOf(f.path))))}
      </Menu>
    )} />
    {!flows.length && <Note>{t('Import an OpenAPI spec, a Postman collection or a flow file, or start with an empty one.')}</Note>}
    {q && !shown.length && <Note>{t('Nothing matches “%text”.', { text: filter.trim() })}</Note>}
    {asking?.type === 'rename' && <RenameCollection flow={asking.flow} onClose={close} />}
    {asking?.type === 'edit' && <NameDialog title={t(asking.title)} description={asking.hint} label={t(asking.label)} value={asking.value} action={t(asking.action)} onSave={asking.save} onClose={close} />}
    {asking?.type === 'folder' && <NameDialog title={t('Move to a new folder')} description={folderHint} label={t('Folder name')} action={t('Move')} onSave={(x) => moveFlow(asking.flow.id, x)} onClose={close} />}
    {asking?.type === 'renameFolder' && <NameDialog title={t('Rename folder')} description={folderHint} label={t('Folder name')} value={asking.path} action={t('Rename')} onSave={async (x) => { if (folderPath(x)) await moveFolder(asking.path, x) }} onClose={close} />}
  </>
}
