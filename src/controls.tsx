import { FileIcon, UploadIcon, PlusIcon, XIcon, type LucideIcon } from 'lucide-react'
import { useEffect, useId, useState, type ComponentProps, type ReactNode } from 'react'
import { create } from 'zustand'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import type { FormField, KV } from '../shared/types.ts'
import { errorMessage, kv } from '../shared/util.ts'
import { CodeInput } from './highlight.tsx'
import { t, useLang } from './i18n.ts'
import { notify } from './store.ts'

/* App-specific pieces built from the shadcn components in components/ui. */

export const STATUS = { passed: ['Passed', 'text-success'], failed: ['Failed', 'text-destructive'], stopped: ['Stopped', 'text-foreground'], running: ['Running', 'text-primary'] } as const
export const ms = (n: number) => (n < 1000 ? `${n} ms` : `${(n / 1000).toFixed(n < 10_000 ? 2 : 1)} s`)
export const mono = 'font-mono text-xs md:text-xs'

export const IconButton = ({ icon: Icon, label, ...rest }: { icon: LucideIcon; label: string } & ComponentProps<typeof Button>) => (
  <Tooltip>
    <TooltipTrigger asChild>
      <Button type="button" variant="ghost" size="icon-sm" aria-label={label} className="text-muted-foreground" {...rest}><Icon /></Button>
    </TooltipTrigger>
    <TooltipContent>{label}</TooltipContent>
  </Tooltip>
)

export const AddButton = ({ children, ...rest }: ComponentProps<typeof Button>) => (
  <Button type="button" variant="ghost" size="sm" className="self-start text-muted-foreground" {...rest}><PlusIcon />{children}</Button>
)

export function Choice<T extends string>({ value, onChange, options, label, className, id, size, color, placeholder }: {
  value: T; onChange: (v: T) => void; options: readonly (readonly [T, string])[]; label?: string; className?: string; id?: string; size?: 'sm' | 'default'; color?: (v: T) => string; placeholder?: string
}) {
  return (
    <Select value={value} onValueChange={(v) => onChange(v as T)}>
      <SelectTrigger id={id} aria-label={label} size={size} className={className}><SelectValue placeholder={placeholder} /></SelectTrigger>
      <SelectContent position="popper">{options.map(([v, text]) => <SelectItem key={v} value={v}>{color ? <span className={cn('font-mono text-xs font-semibold', color(v))}>{text}</span> : text}</SelectItem>)}</SelectContent>
    </Select>
  )
}

type IconOption<T extends string> = { value: T; text: string; icon?: LucideIcon; hint?: string }
/** A setting shown as the icon of its current value. The menu names every option. */
export function IconChoice<T extends string>({ value, onChange, options, label, icon }: { value: T; onChange: (v: T) => void; options: readonly IconOption<T>[]; label: string; icon?: LucideIcon }) {
  const current = options.find((o) => o.value === value) ?? options[0]!
  const TriggerIcon = icon ?? current.icon!
  const name = `${label}: ${current.text}`
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild><Button type="button" variant="outline" size="icon" aria-label={name}><TriggerIcon /></Button></DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent>{name}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" className="w-auto max-w-72">
        <DropdownMenuRadioGroup value={value} onValueChange={(v) => onChange(v as T)}>
          {options.map(({ value: v, text, icon: Icon, hint }) => (
            <DropdownMenuRadioItem key={v} value={v} className={cn(hint && 'items-start')}>
              {Icon && <Icon className={cn(hint && 'mt-0.5')} />}<span>{text}{hint && <small className="block text-xs text-muted-foreground">{hint}</small>}</span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function Labeled({ label, hint, children }: { label: string; hint?: string; children: (id: string) => ReactNode }) {
  const id = useId()
  return <Field className="gap-1.5"><FieldLabel htmlFor={id}>{label}</FieldLabel>{children(id)}{hint && <FieldDescription className="text-xs">{hint}</FieldDescription>}</Field>
}

// Important, so a method keeps its color while it is highlighted in a list.
const METHOD: Record<string, string> = { GET: 'text-success!', POST: 'text-method-post!', PUT: 'text-method-put!', PATCH: 'text-method-put!', DELETE: 'text-destructive!' }
export const methodColor = (m: string) => METHOD[m] ?? 'text-muted-foreground!'
export const Method = ({ name, className }: { name: string; className?: string }) => <b className={cn('font-mono text-[11px] font-semibold', methodColor(name), className)}>{name}</b>
/** Asks whether an import updates a collection that is already there. */
export function IntoChoice({ title = t('You already have this API'), name, note, other = t('Keeps both, so you will see this API twice.'), update, disabled, onChange }: { title?: string; name: string; note: string; other?: string; update: boolean; disabled?: boolean; onChange: (update: boolean) => void }) {
  const group = useId()
  const row = (value: boolean, label: string, hint: string) => (
    <label className={cn('flex cursor-pointer gap-2.5 rounded-lg border p-2.5 text-sm has-focus-visible:ring-3 has-focus-visible:ring-ring/50', update === value ? 'border-primary bg-primary/10' : 'hover:bg-muted')}>
      <input type="radio" name={group} className="mt-0.5 size-4 shrink-0 accent-primary outline-none" checked={update === value} disabled={disabled} onChange={() => onChange(value)} />
      <span className="min-w-0"><span className="block font-medium wrap-anywhere">{label}</span><span className="block text-xs text-muted-foreground">{hint}</span></span>
    </label>
  )
  return (
    <fieldset className="flex min-w-0 flex-col gap-2">
      <legend className="mb-2 text-sm font-semibold">{title}</legend>
      {row(true, t('Update %name', { name }), note)}
      {row(false, t('Add a new collection'), other)}
    </fieldset>
  )
}
/** A box that takes one file by drag and drop or from the file window. `name` is the file it has. */
export function FileDrop({ name, title, hint, accept, onFile }: { name?: string; title: string; hint: string; accept: string; onFile: (f: File) => void }) {
  const [over, setOver] = useState(false)
  // A file dropped next to the box would otherwise replace the page.
  useEffect(() => {
    const stop = (e: DragEvent) => e.preventDefault()
    addEventListener('dragover', stop)
    addEventListener('drop', stop)
    return () => { removeEventListener('dragover', stop); removeEventListener('drop', stop) }
  }, [])
  const Icon = name ? FileIcon : UploadIcon
  return (
    <label className={cn('flex min-h-36 cursor-pointer flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-muted-foreground/50 p-4 text-center text-sm transition-colors hover:bg-muted focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50', over && 'border-primary bg-primary/10')}
      onDragOver={(e) => { e.preventDefault(); setOver(true) }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false) }}
      onDrop={(e) => { e.preventDefault(); setOver(false); if (e.dataTransfer.files[0]) onFile(e.dataTransfer.files[0]) }}>
      <Icon className="size-6 text-muted-foreground" />
      <span className="max-w-full font-medium wrap-anywhere">{name ?? title}</span>
      <span className="text-xs text-muted-foreground">{hint}</span>
      <input type="file" accept={accept} className="sr-only" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) onFile(f) }} />
    </label>
  )
}

export const Note = ({ children }: { children: ReactNode }) => <p className="text-sm text-muted-foreground">{children}</p>
export const Problem = ({ children }: { children: ReactNode }) => <p role="alert" className="text-sm wrap-anywhere text-destructive">{children}</p>
export const Heading = ({ children }: { children: ReactNode }) => <h3 className="text-sm font-semibold">{children}</h3>
export const Code = ({ children }: { children: ReactNode }) => <pre className="max-h-[420px] overflow-auto rounded-md bg-canvas p-2.5 font-mono text-xs whitespace-pre-wrap wrap-anywhere">{children}</pre>

type Question = { title: string; body: string; action: string }
const useQuestion = create<{ open: boolean; ask: Question; answer: (yes: boolean) => void }>(() => ({ open: false, ask: { title: '', body: '', action: '' }, answer: () => {} }))
/** Asks before a destructive action. Resolves to false when dismissed. */
export const confirmAction = (ask: Question) =>
  new Promise<boolean>((resolve) => useQuestion.setState({ open: true, ask, answer: (yes) => { useQuestion.setState({ open: false }); resolve(yes) } }))

/** Asks before blocks are deleted, by name. Says no while a question is already open, such as when Delete is pressed twice. */
export async function confirmDeleteBlocks(names: string[]): Promise<boolean> {
  if (useQuestion.getState().open) return false
  const one = names.length === 1
  const list = names.slice(0, 3).join(', ') + (names.length > 3 ? ` +${names.length - 3}` : '')
  return confirmAction({
    title: one ? t('Delete %name?', { name: names[0] }) : t('Delete %n blocks?', { n: names.length }),
    body: one ? t('Its settings and connections are deleted too. Press Ctrl+Z to undo.') : t('%list. Their settings and connections are deleted too. Press Ctrl+Z to undo.', { list }),
    action: one ? t('Delete block') : t('Delete blocks'),
  })
}

export function ConfirmHost() {
  useLang()
  const { open, ask, answer } = useQuestion()
  return (
    <AlertDialog open={open} onOpenChange={(next) => { if (!next) answer(false) }}>
      <AlertDialogContent>
        <AlertDialogHeader><AlertDialogTitle>{ask.title}</AlertDialogTitle><AlertDialogDescription>{ask.body}</AlertDialogDescription></AlertDialogHeader>
        <AlertDialogFooter><AlertDialogCancel>{t('Cancel')}</AlertDialogCancel><AlertDialogAction variant="destructive" onClick={() => answer(true)}>{ask.action}</AlertDialogAction></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

const MAX_FILE = 5 * 1024 * 1024
async function readFile(f: File): Promise<FormField['file']> {
  if (f.size > MAX_FILE) throw new Error(t('%name is larger than 5 MB.', { name: f.name }))
  const url = await new Promise<string>((ok, fail) => {
    const r = new FileReader()
    r.onload = () => ok(String(r.result))
    r.onerror = () => fail(new Error(t('%name could not be read.', { name: f.name })))
    r.readAsDataURL(f)
  })
  return { name: f.name, type: f.type || 'application/octet-stream', base64: url.slice(url.indexOf(',') + 1) }
}

export function KVEditor<T extends FormField | KV>({ rows, onChange, noun, files }: { rows: T[]; onChange: (rows: T[]) => void; noun: 'parameter' | 'header' | 'field'; files?: boolean }) {
  const word = t(noun)
  const edit = (i: number, change: Partial<FormField>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...change } : r)))
  return (
    <div className="flex flex-col gap-1">
      {rows.map((r, i) => {
        const file = (r as FormField).file
        return (
          <div className="flex items-center gap-1" key={r.id}>
            <Checkbox className="mr-1" checked={r.enabled} aria-label={t('Send %name', { name: r.key || word })} onCheckedChange={(v) => edit(i, { enabled: v === true })} />
            <CodeInput className="w-0 flex-1" value={r.key} placeholder={t('Name')} aria-label={t('%noun name', { noun: word })} onChange={(key) => edit(i, { key })} />
            {file
              ? <Button type="button" variant="outline" className="w-0 flex-1 justify-between font-mono text-xs" title={t('Remove file')} onClick={() => edit(i, { file: undefined })}><span className="truncate">{file.name}</span><XIcon /></Button>
              : <CodeInput className="w-0 flex-1" value={r.value} placeholder={t('Value')} aria-label={t('%noun value', { noun: word })} onChange={(value) => edit(i, { value })} />}
            {files && !file && (
              <Button asChild variant="outline" className="focus-within:ring-3 focus-within:ring-ring/50">
                <label>{t('File')}
                  <input className="sr-only" type="file" onChange={async (e) => {
                    const f = e.target.files?.[0]
                    if (!f) return
                    try { edit(i, { file: await readFile(f) }) } catch (err) { notify(errorMessage(err), true) }
                  }} />
                </label>
              </Button>
            )}
            <IconButton icon={XIcon} label={t('Remove %name', { name: r.key || word })} onClick={() => onChange(rows.filter((_, j) => j !== i))} />
          </div>
        )
      })}
      <AddButton onClick={() => onChange([...rows, kv('') as T])}>{t('Add %noun', { noun: word })}</AddButton>
    </div>
  )
}

type ResizeProps = { label: string; width: number; normal: number; min: number; max: () => number; onResize: (width: number) => void; onDragging?: (dragging: boolean) => void; toWidth: (x: number) => number; keys?: 1 | -1; className?: string }
/** The draggable edge of a side panel. `toWidth` turns the pointer position into a width; `keys` is -1 when the panel grows to the left. */
export function ResizeHandle({ label, width, normal, min, max, onResize, onDragging, toWidth, keys = 1, className }: ResizeProps) {
  const [dragging, setDragging] = useState(false)
  const drag = (on: boolean) => { setDragging(on); onDragging?.(on) }
  const shown = Math.min(width, max())
  const resize = (next: number) => onResize(Math.round(Math.max(min, Math.min(max(), next))))
  return (
    <div role="separator" tabIndex={0} aria-orientation="vertical" aria-label={label} aria-valuemin={min} aria-valuemax={max()} aria-valuenow={shown} title={t('Drag to resize. Double-click to reset.')}
      className={cn('z-20 hidden w-2 cursor-col-resize touch-none outline-none before:block before:h-full before:w-0.5 before:transition-colors hover:before:bg-primary focus-visible:before:bg-primary min-[761px]:block', dragging && 'before:bg-primary', className)}
      onPointerDown={(e) => { if (e.button === 0) { e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); drag(true) } }}
      onPointerMove={(e) => { if (dragging) resize(toWidth(e.clientX)) }}
      onLostPointerCapture={() => drag(false)}
      onDoubleClick={() => resize(normal)}
      onKeyDown={(e) => {
        const step = e.key === 'ArrowLeft' ? -16 : e.key === 'ArrowRight' ? 16 : 0
        if (step) { e.preventDefault(); resize(shown + step * keys) }
      }} />
  )
}
