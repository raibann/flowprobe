import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { cn } from '@/lib/utils'
import { runVariables } from '../shared/environments.ts'
import { openVariable, suggestVariables, type OpenVariable, type Suggestion } from '../shared/template.ts'
import { t } from './i18n.ts'
import { useStore } from './store.ts'

type Field = HTMLInputElement | HTMLTextAreaElement
type Open = OpenVariable & { items: Suggestion[]; active: number }

/** Suggests variables while one is typed. `copy` is the colored text behind the field, which shows where the caret is. */
export function useSuggestions<T extends Field>(fieldRef: RefObject<T | null>, json = false) {
  const [open, setOpen] = useState<Open | null>(null)
  const copy = useRef<HTMLDivElement>(null)
  const id = useId()
  const look = () => {
    const el = fieldRef.current
    const at = el && el.selectionStart === el.selectionEnd ? openVariable(el.value, el.selectionStart ?? 0) : null
    if (!el || !at) return setOpen(null)
    const editing = at.end > (el.selectionStart ?? 0) ? el.value.slice(at.start, at.end).replace(/[{}\s]/g, '') : undefined
    const { nodes, variables, globals, environment } = useStore.getState()
    const items = suggestVariables({ nodes, variables: runVariables(variables, globals, environment) }, at.query, editing)
    // In JSON a single "{" usually starts an object, so Enter has to stay a new line there.
    setOpen(items.length ? { ...at, items, active: json && at.single && !at.query ? -1 : 0 } : null)
  }
  const accept = (item: Suggestion) => {
    const el = fieldRef.current
    if (!el || !open) return
    el.focus()
    el.setSelectionRange(open.start, open.end)
    // Goes through the browser, so Ctrl+Z works.
    document.execCommand('insertText', false, `{{${item.name}}}`)
    setOpen(null)
  }
  const onKeyDown = (e: KeyboardEvent) => {
    if (!open || e.nativeEvent.isComposing || e.ctrlKey || e.metaKey || e.altKey) return
    const n = open.items.length
    if (e.key === 'ArrowDown') setOpen({ ...open, active: (open.active + 1) % n })
    else if (e.key === 'ArrowUp') setOpen({ ...open, active: open.active <= 0 ? n - 1 : open.active - 1 })
    else if ((e.key === 'Enter' || (e.key === 'Tab' && !e.shiftKey)) && open.active >= 0) accept(open.items[open.active])
    else if (e.key === 'Escape') setOpen(null)
    else return
    e.preventDefault()
    e.stopPropagation()
  }
  return {
    copy, look,
    props: {
      onKeyDown,
      onBlur: () => setOpen(null),
      // Moving the caret away closes the list, but does not open it.
      onSelect: () => {
        const el = fieldRef.current
        if (open && el && openVariable(el.value, el.selectionStart ?? 0)?.start !== open.start) setOpen(null)
      },
      'aria-autocomplete': 'list' as const,
      'aria-controls': open ? id : undefined,
      'aria-activedescendant': open && open.active >= 0 ? `${id}-${open.active}` : undefined,
    },
    expanded: !!open,
    list: open && <List id={id} open={open} copy={copy} onPick={accept} />,
  }
}

/** Where a character of the colored text is on the screen. */
function characterRect(root: HTMLElement, offset: number) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const length = node.nodeValue!.length
    if (offset < length) {
      const range = document.createRange()
      range.setStart(node, offset)
      range.setEnd(node, offset + 1)
      return range.getBoundingClientRect()
    }
    offset -= length
  }
}

function List({ id, open, copy, onPick }: { id: string; open: Open; copy: RefObject<HTMLDivElement | null>; onPick: (item: Suggestion) => void }) {
  const ref = useRef<HTMLUListElement>(null)
  useLayoutEffect(() => {
    const place = () => {
      const el = ref.current!
      const at = copy.current && characterRect(copy.current, open.start)
      const frame = copy.current?.parentElement?.parentElement?.getBoundingClientRect()
      if (!at || !frame) return
      const above = at.bottom + 8 + el.offsetHeight > innerHeight && at.top > el.offsetHeight + 8
      el.style.left = `${Math.max(8, Math.min(Math.max(at.left, frame.left), innerWidth - el.offsetWidth - 8))}px`
      el.style.top = `${above ? at.top - el.offsetHeight - 6 : at.bottom + 6}px`
      el.style.visibility = at.bottom < frame.top || at.top > frame.bottom ? 'hidden' : 'visible'
    }
    place()
    const onScroll = (e: Event) => { if (e.target !== ref.current) place() }
    addEventListener('scroll', onScroll, true)
    addEventListener('resize', place)
    return () => { removeEventListener('scroll', onScroll, true); removeEventListener('resize', place) }
  }, [open, copy])
  useLayoutEffect(() => { ref.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' }) }, [open.active])
  return createPortal(
    <ul ref={ref} id={id} role="listbox" aria-label={t('Variables')} className="fixed z-50 max-h-60 w-72 max-w-[calc(100vw-16px)] overflow-y-auto rounded-lg bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10">
      {open.items.map((s, i) => {
        const unset = !s.value && !s.from && !s.builtIn
        return (
          <li key={s.name} id={`${id}-${i}`} role="option" aria-selected={i === open.active} onMouseDown={(e) => { e.preventDefault(); if (e.button === 0) onPick(s) }}
            className={cn('flex cursor-pointer items-baseline justify-between gap-3 rounded-md px-2 py-1 text-xs hover:bg-accent/60', i === open.active && 'bg-accent hover:bg-accent')}>
            <span className={cn('max-w-[65%] shrink-0 truncate font-mono', unset ? 'text-destructive' : 'text-variable')} title={s.name}>{s.name}</span>
            <span className="truncate text-muted-foreground">{s.builtIn ? t('Built in') : s.from ? t('From %name', { name: s.from }) : s.value || t('not set')}</span>
          </li>
        )
      })}
    </ul>, document.body)
}
