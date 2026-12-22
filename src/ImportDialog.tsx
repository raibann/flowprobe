import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import type { Collection, OpChange, SyncPreview } from '../shared/types.ts'
import { hasSource } from '../shared/library.ts'
import { errorMessage } from '../shared/util.ts'
import { api, type ImportInput } from './api.ts'
import { Heading, IntoChoice, Labeled, Method, Note, Problem, mono } from './controls.tsx'
import { FlowFileImport } from './FlowFileImport.tsx'
import { t } from './i18n.ts'
import { afterImport, flush, notify, openFlow, useStore } from './store.ts'

/** Imports a new collection, fills an empty one, or previews and merges a new version of one. */
export function ImportDialog({ into, onClose }: { into?: Collection; onClose: () => void }) {
  const target = into && hasSource(into) ? into : undefined
  const [kind, setKind] = useState<'openapi' | 'postman'>(target?.kind ?? 'openapi')
  const [flowFile, setFlowFile] = useState(false)
  const [url, setUrl] = useState(target?.sourceUrl ?? '')
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [ready, setReady] = useState<{ preview: SyncPreview; input: ImportInput; twin?: string } | null>(null)
  const name = useStore((s) => s.flows.find((f) => f.collectionId === (into?.id ?? ready?.twin))?.name ?? '')
  /** Whether an existing collection is updated, either the one it was opened for or one that was found. */
  const updates = Boolean(target || (ready?.twin && ready.input.collectionId))

  const work = async (fn: () => Promise<void>) => {
    setBusy(true)
    setError('')
    try { await fn() } catch (e) { setError(errorMessage(e)) } finally { setBusy(false) }
  }
  const check = () => work(async () => {
    const useUrl = kind === 'openapi' && !text.trim()
    const input: ImportInput = { kind, collectionId: into?.id, ...(useUrl ? { url: url.trim() } : { text }) }
    // Saving first makes sure the preview counts blocks that were just added.
    await flush()
    const res = await api.previewImport(input)
    const found = { ...input, text: res.text }
    if (res.twin) await choose(found, res.twin, true)
    else setReady({ preview: res.preview, input: found })
  })
  const choose = async (from: ImportInput, twin: string, update: boolean) => {
    const input = { ...from, collectionId: update ? twin : undefined }
    setReady({ preview: (await api.previewImport(input)).preview, input, twin })
  }
  const apply = () => work(async () => {
    await flush()
    const { flowId, updatedFlows } = await api.applyImport(ready!.input)
    await afterImport(updatedFlows)
    if (flowId) await openFlow(flowId)
    else if (ready!.twin) await openFlow(useStore.getState().flows.find((f) => f.collectionId === ready!.twin)!.id)
    notify(updates ? t(updatedFlows.length === 1 ? 'Synced %name. %n flow updated.' : 'Synced %name. %n flows updated.', { name, n: updatedFlows.length }) : t('Imported %n requests.', { n: ready!.preview.added.length }))
    onClose()
  })
  const p = ready?.preview
  const nothing = updates && p && !p.added.length && !p.changed.length && !p.removed.length
  const intro = flowFile ? t('Adds the flow, with its requests in folders.')
    : !p ? (target ? t('Preview what changed before anything is updated.') : t('Preview the requests before adding them to your library.'))
    : nothing ? t('Everything is already up to date.')
    : updates ? t('Your saved variables, checks, edited values and connections are kept.') : t('%name has %n requests.', { name: p.name, n: p.added.length })
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader><DialogTitle>{target ? t('Sync %name', { name }) : flowFile ? t('Import a flow file') : t('Import requests')}</DialogTitle><DialogDescription>{intro}</DialogDescription></DialogHeader>
        {!target && !p && (
          <Tabs value={flowFile ? 'flow' : kind} onValueChange={(k) => { setFlowFile(k === 'flow'); if (k !== 'flow') setKind(k as typeof kind); setText(''); setError('') }}>
            <TabsList><TabsTrigger value="openapi">OpenAPI / Swagger</TabsTrigger><TabsTrigger value="postman">{t('Postman collection')}</TabsTrigger><TabsTrigger value="flow">{t('Flow file')}</TabsTrigger></TabsList>
          </Tabs>
        )}
        {flowFile ? <FlowFileImport into={into} onClose={onClose} /> : !p ? (
          <form className="flex min-w-0 flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void check() }}>
            {kind === 'openapi' && <Labeled label={t('Spec URL')} hint={t('Localhost addresses work.')}>{(f) => <Input id={f} value={url} placeholder="http://localhost:3000/openapi.json" onChange={(e) => setUrl(e.target.value)} />}</Labeled>}
            <Labeled label={kind === 'openapi' ? t('Or choose a JSON or YAML file') : t('Collection file (v2.1 JSON)')}>{(f) => <Input id={f} type="file" accept=".json,.yaml,.yml" onChange={async (e) => setText((await e.target.files?.[0]?.text()) ?? '')} />}</Labeled>
            <Labeled label={t('Or paste it here')}>{(f) => <Textarea id={f} className={`${mono} max-h-48`} value={text} spellCheck={false} onChange={(e) => setText(e.target.value)} />}</Labeled>
            {error && <Problem>{error}</Problem>}
            <DialogFooter><Button type="submit" disabled={busy || !(text.trim() || (kind === 'openapi' && url.trim()))}>{busy ? t('Reading…') : t('Preview')}</Button></DialogFooter>
          </form>
        ) : (
          <div className="flex min-w-0 flex-col gap-4">
            <div className="flex max-h-[50vh] flex-col gap-4 overflow-y-auto">
              {ready.twin && <IntoChoice name={name} update={updates} disabled={busy} onChange={(update) => void work(() => choose(ready.input, ready.twin!, update))} note={t('Adds new requests and updates changed ones. Your blocks stay.')} />}
              <Changes title={t('Changed')} list={p.changed} />
              <Changes title={t('Removed')} list={p.removed} note={t('Blocks that use these stay in your flows, marked as removed.')} />
              <Changes title={updates ? t('Added') : t('Requests')} list={p.added} />
              {p.unchanged > 0 && <Note>{t('%n unchanged', { n: p.unchanged })}</Note>}
              {p.warnings.length > 0 && <section><Heading>{t('Check these yourself')}</Heading><ul className="mt-1 list-disc pl-4 text-sm">{p.warnings.map((w) => <li key={w}>{w}</li>)}</ul></section>}
            </div>
            {error && <Problem>{error}</Problem>}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setReady(null)}>{t('Back')}</Button>
              {nothing ? <Button type="button" onClick={onClose}>{t('Close')}</Button> : <Button type="button" disabled={busy} onClick={() => void apply()}>{updates ? t('Apply changes') : t('Import')}</Button>}
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}

const Changes = ({ title, list, note }: { title: string; list: OpChange[]; note?: string }) => !list.length ? null : (
  <section>
    <Heading>{title} ({list.length})</Heading>
    {note && <Note>{note}</Note>}
    <ul className="mt-1 flex flex-col gap-2 text-sm">{list.map((c) => (
      <li key={c.opKey} className="wrap-anywhere"><Method name={c.method} /> {c.name}
        {[...c.changes, ...(c.usedIn.length ? [t('Used in %list', { list: c.usedIn.join(', ') })] : [])].map((x) => <small key={x} className="block text-xs text-muted-foreground">{x}</small>)}
      </li>
    ))}</ul>
  </section>
)
