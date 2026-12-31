import { ChevronDownIcon, LayersIcon, PlusIcon, Settings2Icon, Trash2Icon } from 'lucide-react'
import { useRef, useState, type FormEvent } from 'react'
import { flushSync } from 'react-dom'
import { create } from 'zustand'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { environmentProblem } from '../shared/environments.ts'
import { errorMessage, uid } from '../shared/util.ts'
import { IconButton, Problem, confirmAction } from './controls.tsx'
import { t } from './i18n.ts'
import { pickEnvironment, saveEnvironments, useStore } from './store.ts'

const useDialog = create(() => ({ open: false }))
export const manageEnvironments = () => useDialog.setState({ open: true })

/** Always shows the name, because it decides which server a run reaches. */
export function EnvironmentSwitch() {
  const list = useStore((s) => s.environments)
  const active = useStore((s) => s.environment)
  const open = useDialog((s) => s.open)
  const name = list.find((e) => e.id === active)?.name ?? t('Default')
  return <>
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="outline" aria-label={t('Environment: %name', { name })} title={t('Environment: %name', { name })}><LayersIcon /><span className="max-w-32 truncate">{name}</span><ChevronDownIcon className="text-muted-foreground" /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto max-w-72 min-w-48">
        <DropdownMenuRadioGroup value={active} onValueChange={pickEnvironment}>
          <DropdownMenuRadioItem value="">{t('Default')}</DropdownMenuRadioItem>
          {list.map((e) => <DropdownMenuRadioItem key={e.id} value={e.id}><span className="truncate">{e.name}</span></DropdownMenuRadioItem>)}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={manageEnvironments}><Settings2Icon />{t('Manage environments')}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
    {open && <EnvironmentDialog onClose={() => useDialog.setState({ open: false })} />}
  </>
}

function EnvironmentDialog({ onClose }: { onClose: () => void }) {
  const saved = useStore((s) => s.environments)
  const [list, setList] = useState(() => (saved.length ? saved : [{ id: uid(), name: '' }]))
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const box = useRef<HTMLUListElement>(null)
  const add = () => {
    flushSync(() => setList([...list, { id: uid(), name: '' }]))
    box.current?.querySelector<HTMLInputElement>('li:last-child input')?.focus()
  }
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    // A new row that was left empty is not a mistake.
    const next = list.filter((x) => x.name.trim() || saved.some((s) => s.id === x.id))
    const problem = environmentProblem(next)
    if (problem) return setError(problem === 'empty' ? t('Give every environment a name.') : t('Two environments have the same name.'))
    const gone = saved.filter((s) => !next.some((x) => x.id === s.id))
    if (gone.length && !(await confirmAction({ title: t('Delete %name?', { name: gone.map((x) => x.name).join(', ') }), body: t('The values that variables have for it are deleted too, in every collection. Default values stay. This cannot be undone.'), action: t('Delete') }))) return
    setBusy(true)
    try {
      await saveEnvironments(next)
      onClose()
    } catch (err) {
      setError(errorMessage(err))
      setBusy(false)
    }
  }
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent>
        <form onSubmit={(e) => void submit(e)} className="flex min-w-0 flex-col gap-4">
          <DialogHeader>
            <DialogTitle>{t('Environments')}</DialogTitle>
            <DialogDescription>{t('For example Staging and Production. Each variable can have its own value in each one, and uses its default value where it has none.')}</DialogDescription>
          </DialogHeader>
          <ul ref={box} className="flex max-h-[50vh] flex-col gap-1.5 overflow-y-auto p-1">
            {list.map((e) => (
              <li key={e.id} className="flex items-center gap-1">
                <Input value={e.name} maxLength={60} aria-label={t('Name')} placeholder="Staging" onChange={(x) => { setError(''); setList(list.map((y) => (y.id === e.id ? { ...y, name: x.target.value } : y))) }} />
                <IconButton icon={Trash2Icon} label={t('Remove %name', { name: e.name || t('name') })} onClick={() => setList(list.filter((y) => y.id !== e.id))} />
              </li>
            ))}
          </ul>
          <Button type="button" variant="outline" size="sm" className="self-start" onClick={add}><PlusIcon />{t('Add environment')}</Button>
          {error && <Problem>{error}</Problem>}
          <DialogFooter><Button type="button" variant="outline" onClick={onClose}>{t('Cancel')}</Button><Button type="submit" disabled={busy}>{t('Save')}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
