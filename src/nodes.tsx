import { Handle, Position, type NodeProps, type NodeTypes } from '@xyflow/react'
import { ArrowRightLeftIcon, ClockIcon, LogInIcon, RepeatIcon, SplitIcon, WorkflowIcon, type LucideIcon } from 'lucide-react'
import { memo, useMemo } from 'react'
import { cn } from '@/lib/utils'
import { providedVariables, usedVariables } from '../shared/template.ts'
import type { NodeData, Step } from '../shared/types.ts'
import { Method, ms } from './controls.tsx'
import { Highlight } from './highlight.tsx'
import { t, useLang, type Key } from './i18n.ts'
import { useAllVariables, useStore } from './store.ts'

type BlockData = Exclude<NodeData, { kind: 'start' }>
export const BLOCK_ICONS: Record<BlockData['kind'], LucideIcon> = { request: ArrowRightLeftIcon, condition: SplitIcon, loop: RepeatIcon, delay: ClockIcon, flow: WorkflowIcon }
const PORTS: Record<BlockData['kind'], [string, Key][]> = {
  request: [['success', 'Success'], ['fail', 'Fail']],
  condition: [['true', 'True'], ['false', 'False']],
  loop: [['each', 'Each item'], ['done', 'Done']],
  delay: [['done', 'Done']],
  flow: [['success', 'Success'], ['fail', 'Fail']],
}
const BORDER = { idle: '', success: 'border-success', fail: 'border-destructive', running: 'border-primary motion-safe:animate-pulse' }
const card = (selected: boolean) => cn('rounded-lg border bg-card text-xs text-card-foreground shadow-sm', selected && 'outline-2 outline-offset-1 outline-primary')

function describe(d: BlockData) {
  if (d.kind === 'condition') {
    const op = { eq: '=', neq: '≠', contains: t('contains'), exists: t('exists'), missing: t('is missing'), lt: '<', gt: '>', matches: t('matches') }[d.op]
    return `${d.left || '…'} ${op}${d.op === 'exists' || d.op === 'missing' ? '' : ` ${d.right || '…'}`}`
  }
  if (d.kind === 'loop') return d.mode === 'count' ? t('Repeat %n times', { n: d.source || '…' }) : t('For each %item in %list', { item: d.item || 'item', list: d.source || '…' })
  if (d.kind === 'delay') return t('Wait %n ms', { n: d.ms || '…' })
  return ''
}

const Block = memo(function Block({ id, data, selected }: NodeProps & { data: BlockData }) {
  useLang()
  const step = useStore((s) => s.steps.findLast((x) => x.nodeId === id)) as Step | undefined
  const nodes = useStore((s) => s.nodes)
  const variables = useAllVariables()
  const used = useMemo(() => usedVariables(data), [data])
  const unset = useMemo(() => {
    const provided = providedVariables({ nodes, variables })
    return new Set(used.filter((v) => !provided.has(v)))
  }, [nodes, variables, used])
  const source = data.kind === 'request' ? data.ref?.collectionId : undefined
  const shared = useStore((s) => (source && s.flows.find((f) => f.id === s.id)?.collectionId !== source ? s.flows.find((f) => f.collectionId === source)?.name : undefined))
  const target = useStore((s) => (data.kind === 'flow' ? s.flows.find((f) => f.id === data.flowId)?.name : undefined))
  const Icon = BLOCK_ICONS[data.kind]
  return (
    <div className={cn(card(selected), 'w-[230px]', BORDER[step?.status ?? 'idle'])}>
      <div className="flex gap-2 rounded-t-[7px] bg-muted px-2.5 py-2 font-semibold"><Icon className="mt-px size-3.5 shrink-0 text-muted-foreground" /><span className="wrap-anywhere">{data.name}</span></div>
      {data.kind === 'request' && data.missing && <div className="mx-2 mt-2 rounded-md border border-destructive px-2 py-1 text-destructive">{t('Removed from the API spec')}</div>}
      {data.kind === 'flow' && <div className={cn('px-2.5 pt-2 wrap-anywhere', target === undefined ? 'text-destructive' : 'text-muted-foreground')}>{target ?? (data.flowId ? t('This flow was deleted') : t('No flow chosen'))}</div>}
      {data.kind !== 'flow' && <div className="px-2.5 pt-2 pb-0.5 font-mono text-[11px] break-all text-muted-foreground">
        {data.kind === 'request' ? <><Method name={data.request.method} /> <Highlight text={data.request.url.replace(/^\{\{[^{}]+\}\}(?=\/)/, '')} /></> : <Highlight text={describe(data)} />}
      </div>}
      {shared && <div className="truncate px-2.5 pt-0.5 text-[11px] text-muted-foreground" title={shared}>{t('From %name', { name: shared })}</div>}
      <div className="flex items-start justify-between pt-1 pb-1.5">
        <div className="relative px-3 py-0.5"><Handle type="target" position={Position.Left} id="in" />{data.kind === 'request' ? t('Send') : t('In')}</div>
        <div>{PORTS[data.kind].map(([port, label]) => (
          <div key={port} className={cn('relative px-3 py-0.5 text-right', step?.port === port && 'font-semibold')}>{t(label)}<Handle type="source" position={Position.Right} id={port} /></div>
        ))}</div>
      </div>
      {used.length > 0 && (
        <ul className="border-t px-2.5 py-1.5 font-mono text-[11px]">
          {used.map((v) => <li key={v} className={cn('flex justify-between', unset.has(v) ? 'text-destructive' : 'text-variable')}>{v}{unset.has(v) && <span>{t('not set')}</span>}</li>)}
        </ul>
      )}
      {step && (
        <div className="flex justify-between border-t px-2.5 py-1.5 text-muted-foreground">
          {step.status === 'running' ? (step.detail ?? t('Running…')) : <><b className={cn('font-semibold', step.status === 'fail' ? 'text-destructive' : 'text-success')}>{step.status === 'fail' ? t('Failed') : t('Passed')}</b><span>{step.response ? `${step.response.status} · ` : ''}{ms(step.durationMs)}{step.iteration ? ` · ${step.iteration}` : ''}</span></>}
        </div>
      )}
    </div>
  )
})

function Start({ selected }: NodeProps) {
  useLang()
  return <div className={cn(card(selected), 'flex w-[110px] items-center gap-2 border-l-4 border-l-primary px-2.5 py-2 font-semibold')}>
    <LogInIcon className="size-3.5 text-muted-foreground" />{t('Start')}
    <Handle type="source" position={Position.Right} id="out" />
  </div>
}

export const nodeTypes: NodeTypes = { start: Start, request: Block, condition: Block, loop: Block, delay: Block, flow: Block }
