import { useLayoutEffect, useMemo, useRef, type ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { tokens, type Token } from '../shared/json.ts'
import { providedVariables } from '../shared/template.ts'
import { mono } from './controls.tsx'
import { useAllVariables, useStore } from './store.ts'
import { useSuggestions } from './suggest.tsx'

const COLORS: Partial<Record<Token['type'], string>> = { key: 'text-json-key', string: 'text-json-string', number: 'text-json-number', word: 'text-json-word' }
/** Longer text is shown in one color, so typing and scrolling stay fast. */
const MAX_COLORED = 150_000

/** Text with its {{variables}} colored: red when nothing in the flow sets them. With `json`, the rest is colored as JSON. */
export function Highlight({ text, json, variables = true }: { text: string; json?: boolean; variables?: boolean }) {
  const nodes = useStore((s) => s.nodes)
  const list = useAllVariables()
  const provided = useMemo(() => providedVariables({ nodes, variables: list }), [nodes, list])
  if (text.length > MAX_COLORED) return text
  const withVariables = (part: string): ReactNode => !variables || !part.includes('{{') ? part : part.split(/(\{\{[^{}]+\}\})/).map((x, i) => {
    if (i % 2 === 0) return x
    const name = x.slice(2, -2).trim()
    const known = name.startsWith('$') || provided.has(name) || provided.has(name.split(/[.[]/)[0])
    return <span key={i} className={cn('rounded-[3px]', known ? 'bg-variable/15 text-variable' : 'bg-destructive/15 text-destructive')}>{x}</span>
  })
  if (!json) return withVariables(text)
  return tokens(text).map((x, i) => (COLORS[x.type] ? <span key={i} className={COLORS[x.type]}>{withVariables(x.text)}</span> : x.type === 'variable' ? <span key={i}>{withVariables(x.text)}</span> : x.text))
}

const frame = 'rounded-lg border border-input transition-colors focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50 dark:bg-input/30'
const field = 'absolute inset-0 size-full bg-transparent text-transparent caret-foreground outline-none selection:bg-primary/30 selection:text-transparent placeholder:text-muted-foreground'
type FieldProps = { value: string; onChange: (value: string) => void; id?: string; 'aria-label'?: string; placeholder?: string; className?: string }

/** The colored text sets the size and the frame scrolls. The real field lies on top with invisible text. */
function useFollowCaret<T extends HTMLInputElement | HTMLTextAreaElement>(value: string) {
  const frameRef = useRef<HTMLDivElement>(null)
  const fieldRef = useRef<T>(null)
  useLayoutEffect(() => {
    const [box, el] = [frameRef.current, fieldRef.current]
    if (box && el && document.activeElement === el && value && el.selectionStart === value.length) box.scrollTo(box.scrollWidth, box.scrollHeight)
  }, [value])
  return { frameRef, fieldRef }
}

export function CodeInput({ value, onChange, className, ...rest }: FieldProps) {
  const { frameRef, fieldRef } = useFollowCaret<HTMLInputElement>(value)
  const { copy, look, props, expanded, list } = useSuggestions(fieldRef)
  return (
    <div ref={frameRef} data-slot="input" className={cn(mono, frame, 'h-8 w-full min-w-0 overflow-x-auto overflow-y-hidden [scrollbar-width:none]', className)}>
      <div className="relative flex h-full w-max min-w-full items-center">
        <div ref={copy} aria-hidden className="pr-5 pl-2.5 whitespace-pre"><Highlight text={value} /></div>
        <input ref={fieldRef} className={cn(field, 'pr-5 pl-2.5')} value={value} spellCheck={false} autoComplete="off" role="combobox" aria-expanded={expanded} onChange={(e) => { onChange(e.target.value); look() }} {...props} {...rest} />
        {list}
      </div>
    </div>
  )
}

export function CodeArea({ value, onChange, json, className, ...rest }: FieldProps & { json?: boolean }) {
  const { frameRef, fieldRef } = useFollowCaret<HTMLTextAreaElement>(value)
  const { copy, look, props, list } = useSuggestions(fieldRef, json)
  const text = 'px-2.5 pt-2 pb-6 whitespace-pre-wrap wrap-anywhere'
  return (
    <div ref={frameRef} className={cn(mono, frame, 'max-h-[65vh] shrink-0 overflow-y-auto', className)}>
      <div className="relative min-h-40">
        {/* A last empty line needs a character to take up space. */}
        <div ref={copy} aria-hidden className={text}><Highlight text={value.replace(/\r\n?/g, '\n')} json={json} />{'\u200b'}</div>
        <textarea ref={fieldRef} className={cn(field, text, 'resize-none overflow-hidden')} value={value} spellCheck={false} onChange={(e) => { onChange(e.target.value); look() }} {...props} {...rest} />
        {list}
      </div>
    </div>
  )
}
