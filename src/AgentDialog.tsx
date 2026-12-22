import { CheckIcon, CopyIcon, PlusIcon } from 'lucide-react'
import { useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import guide from '../docs/flow-file.md?raw'
import { agentPrompt } from '../shared/agent.ts'
import { Labeled, mono } from './controls.tsx'
import { t, type Key } from './i18n.ts'
import { notify } from './store.ts'

/** The short name on the chip, and the line it adds to the goal. */
const SUGGESTIONS: [Key, Key][] = [
  ['Login', 'Log in, refresh the token, and check that a wrong password is refused.'],
  ['Create, read, update, delete', 'Create a record, read it, update it, delete it, then check that it is gone.'],
  ['Permissions', 'Check that requests without a token or with the wrong role are refused.'],
  ['Invalid input', 'Send missing and invalid fields, and check the error status and message.'],
  ['Status changes', 'Move a record through its statuses in order, and check that a step taken too early is refused.'],
  ['Lists and search', 'Check paging, filters and sorting on the list endpoints.'],
]

/** Shows a prompt to copy into an AI agent that is open in the project of the API. */
export function AgentDialog({ onClose }: { onClose: () => void }) {
  const [goal, setGoal] = useState('')
  const [copied, setCopied] = useState(false)
  const box = useRef<HTMLTextAreaElement>(null)
  const prompt = agentPrompt({ guide, origin: location.origin, goal })
  const change = (text: string) => { setGoal(text); setCopied(false) }
  const lines = goal.split('\n')
  const toggle = (line: string) => change(lines.includes(line) ? lines.filter((x) => x !== line).join('\n') : goal.trim() ? `${goal.trimEnd()}\n${line}` : line)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(prompt)
      setCopied(true)
    } catch {
      // The browser can refuse. Selecting the text leaves one key press to do.
      box.current?.select()
      notify(t('Could not copy. The prompt is selected, so press Ctrl+C.'), true)
    }
  }
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader><DialogTitle>{t('Set up a flow with an AI agent')}</DialogTitle><DialogDescription>{t('Open an AI agent in the project of your API and give it this prompt. It reads the code and writes a flow.json that tests it.')}</DialogDescription></DialogHeader>
        <div className="flex min-w-0 flex-col gap-4">
          <Labeled label={t('What should it test? (optional)')} hint={t('Leave this empty to test the main path through your API.')}>{(f) => <>
            <Textarea id={f} className="max-h-32 min-h-16" value={goal} placeholder={t('Log in, create an order, pay for it, then check its status')} onChange={(e) => change(e.target.value)} />
            <div role="group" aria-label={t('Suggestions')} className="flex flex-wrap gap-1.5">
              {SUGGESTIONS.map(([name, line]) => {
                const on = lines.includes(t(line))
                return <Button key={name} type="button" variant={on ? 'secondary' : 'outline'} size="xs" className="rounded-full" aria-pressed={on} title={t(line)} onClick={() => toggle(t(line))}>{on ? <CheckIcon /> : <PlusIcon />}{t(name)}</Button>
              })}
            </div>
          </>}</Labeled>
          <Labeled label={t('Prompt')} hint={t('When the agent is done, choose Import → Flow file.')}>{(f) => <Textarea ref={box} id={f} readOnly className={cn(mono, 'h-64 field-sizing-fixed')} value={prompt} spellCheck={false} />}</Labeled>
          <DialogFooter><Button type="button" onClick={() => void copy()}>{copied ? <CheckIcon /> : <CopyIcon />}{copied ? t('Copied') : t('Copy prompt')}</Button></DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  )
}
