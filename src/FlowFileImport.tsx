import { FileJsonIcon, UploadIcon } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { cn } from '@/lib/utils'
import type { Collection } from '../shared/types.ts'
import { importFlow } from '../shared/flowfile.ts'
import { findTwin } from '../shared/library.ts'
import { errorMessage } from '../shared/util.ts'
import { validateFlow, type Problems } from '../shared/validate.ts'
import { api } from './api.ts'
import { Heading, IntoChoice, Problem } from './controls.tsx'
import { t } from './i18n.ts'
import { addFlow, flush, notify, replaceBlocks, useStore } from './store.ts'

type Picked = Problems & { file: string; text: string; name: string; requests: number; twin?: { id: string; collectionId: string; name: string; blocks: number } }

/** Takes a flow file by drag and drop or from the file window, and shows what is wrong with it before it is added. `into` is the collection it was opened from. */
export function FlowFileImport({ into, onClose }: { into?: Collection; onClose: () => void }) {
  const [picked, setPicked] = useState<Picked | null>(null)
  const [over, setOver] = useState(false)
  const [update, setUpdate] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  // A file dropped next to the box would otherwise replace the page.
  useEffect(() => {
    const stop = (e: DragEvent) => e.preventDefault()
    addEventListener('dragover', stop)
    addEventListener('drop', stop)
    return () => { removeEventListener('dragover', stop); removeEventListener('drop', stop) }
  }, [])

  const pick = async (f?: File) => {
    if (!f) return
    setError('')
    try {
      const text = await f.text()
      const problems = validateFlow(text, useStore.getState().globals)
      const flow = problems.broken ? undefined : importFlow(text)
      const requests = flow?.doc.nodes.flatMap((n) => (n.data.kind === 'request' ? [n.data.request] : [])) ?? []
      const { collections, flows } = useStore.getState()
      const found = flow && findTwin(requests, { name: flow.name }, into ? [into] : collections, flows)
      const home = flow && into ? flows.find((f) => f.collectionId === into.id) : found?.flow
      if (home) await flush(home.id)
      const blocks = home ? (await api.flow(home.id)).doc.nodes.filter((n) => n.type !== 'start').length : 0
      // Blocks are only replaced by default when this looks like a newer version of the same flow.
      setUpdate(Boolean(home) && (!blocks || Boolean(found?.sameName && found.part >= 0.5)))
      setPicked({ ...problems, file: f.name, text, name: flow?.name ?? '', requests: requests.length, twin: home && { id: home.id, collectionId: home.collectionId, name: home.name, blocks } })
    } catch (e) { setError(errorMessage(e)) }
  }
  const add = async () => {
    setBusy(true)
    setError('')
    try {
      const { text, twin, name } = picked!
      if (twin && update) await replaceBlocks(twin.id, twin.collectionId, text)
      else await addFlow(() => api.importFlow(text))
      notify(twin && update ? t('Updated %name.', { name: twin.name }) : t('Imported %name.', { name }))
      onClose()
    } catch (e) {
      setError(errorMessage(e))
      setBusy(false)
    }
  }
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <label className={cn('flex min-h-36 cursor-pointer flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-muted-foreground/50 p-4 text-center text-sm transition-colors hover:bg-muted focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50', over && 'border-primary bg-primary/10')}
        onDragOver={(e) => { e.preventDefault(); setOver(true) }}
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false) }}
        onDrop={(e) => { e.preventDefault(); setOver(false); void pick(e.dataTransfer.files[0]) }}>
        {picked ? <FileJsonIcon className="size-6 text-muted-foreground" /> : <UploadIcon className="size-6 text-muted-foreground" />}
        <span className="max-w-full font-medium wrap-anywhere">{picked ? picked.file : t('Drop a flow file here, or click to choose one')}</span>
        <span className="text-xs text-muted-foreground">{!picked ? t('A .json file exported from Flowprobe or written by an AI agent') : picked.broken ? t('Choose another file') : t('%name has %n requests.', { name: picked.name, n: picked.requests })}</span>
        <input type="file" accept=".json,application/json" className="sr-only" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; void pick(f) }} />
      </label>
      {picked?.twin && <IntoChoice name={picked.twin.name} update={update} disabled={busy} onChange={setUpdate} {...(into && { title: t('Where should it go?'), other: t('Leaves %name as it is.', { name: picked.twin.name }) })}
        note={picked.twin.blocks ? t('Replaces its %n blocks. Its requests and the values of its variables stay. Ctrl+Z brings the old blocks back.', { n: picked.twin.blocks }) : t('Adds the blocks to its empty flow and links them to its requests.')} />}
      {picked && (picked.errors.length > 0 || picked.warnings.length > 0) && (
        <div className="flex max-h-[35vh] flex-col gap-3 overflow-y-auto">
          <List title={picked.broken ? t('This file cannot be imported') : t('Fix these before you run the flow')} list={picked.errors} bad />
          <List title={t('Check these yourself')} list={picked.warnings} />
        </div>
      )}
      {error && <Problem>{error}</Problem>}
      <DialogFooter><Button type="button" disabled={busy || !picked || picked.broken} onClick={() => void add()}>{picked?.twin && update ? t('Update') : t('Import')}</Button></DialogFooter>
    </div>
  )
}

const List = ({ title, list, bad }: { title: string; list: string[]; bad?: boolean }) => list.length > 0 && (
  <section><Heading>{title}</Heading><ul className={cn('mt-1 list-disc pl-4 text-sm wrap-anywhere', bad && 'text-destructive')}>{list.map((x, i) => <li key={i}>{x}</li>)}</ul></section>
)
