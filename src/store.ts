import type { Connection, EdgeChangeset, NodeChangeset } from '@xyflow/react'
import { useMemo } from 'react'
import { toast } from 'sonner'
import { create } from 'zustand'
import type { Collection, Environment, Flow, FlowEdge, FlowInfo, FlowNode, ImportedOp, LastSent, NodeData, Row, RowResult, RunResult, RunSummary, Step, Variable } from '../shared/types.ts'
import type { LibraryEdit } from '../shared/library.ts'
import { blocksOf, placeOp } from '../shared/sync.ts'
import { arrange } from '../shared/layout.ts'
import { mapKeys, runVariables } from '../shared/environments.ts'
import { errorMessage, requestNode, uid, wasSent } from '../shared/util.ts'
import { api } from './api.ts'
import { t } from './i18n.ts'

type Snapshot = { nodes: FlowNode[]; edges: FlowEdge[] }
export type Summary = Omit<RunResult, 'steps' | 'rows'>

/** Everything that belongs to one open flow. */
type OpenFlow = {
  id: string
  name: string
  nodes: FlowNode[]
  edges: FlowEdge[]
  variables: Variable[]
  parallel: boolean
  selected: string | null
  steps: Step[]
  /** The step of another flow that was picked in the results. Its block is selected then. */
  openStep: string | null
  /** The last response of each request block, by block id. It stays until the block is sent again. */
  lastSent: Record<string, LastSent>
  summary: Summary | null
  /** The rows of a run with a data file, and the number of rows it was started with. `steps` are those of the row at `row`. */
  rows: RowResult[] | null
  row: number
  rowCount: number
  dataFile: File | null
  /** Set while an older run is shown. */
  viewing: RunSummary | null
  runId: string | null
  running: AbortController | null
  runs: RunSummary[]
  saving: 'saved' | 'saving' | 'error'
  undo: Snapshot[]
}

/** The flow on screen is spread over the top level. The other loaded flows wait in `parked`. */
type State = OpenFlow & {
  ready: boolean
  flows: FlowInfo[]
  collections: Collection[]
  /** Variables that every collection can use. */
  globals: Variable[]
  environments: Environment[]
  /** Id of the environment that runs use, or empty for the default values. */
  environment: string
  /** Ids of the open tabs, from left to right. */
  tabs: string[]
  parked: Record<string, OpenFlow>
}

const blank: OpenFlow = {
  id: '', name: '', nodes: [], edges: [], variables: [], parallel: false,
  selected: null, steps: [], openStep: null, lastSent: {}, summary: null, rows: null, row: 0, rowCount: 0, dataFile: null, viewing: null, runId: null, running: null, runs: [], saving: 'saved', undo: [],
}
export const useStore = create<State>(() => ({ ...blank, ready: false, flows: [], collections: [], globals: [], environments: [], environment: '', tabs: [], parked: {} }))
const set = useStore.setState
const get = useStore.getState

const loaded = (id: string): OpenFlow | undefined => (get().id === id ? get() : get().parked[id])
/** Changes a loaded flow, whether or not it is the one on screen. */
const update = (id: string, change: (f: OpenFlow) => Partial<OpenFlow>) => set((s) => {
  if (s.id === id) return change(s)
  const flow = s.parked[id]
  return flow ? { parked: { ...s.parked, [id]: { ...flow, ...change(flow) } } } : s
})
export const isRunning = (id: string) => (s: State) => Boolean(s.id === id ? s.running : s.parked[id]?.running)

export const notify = (text: string, error = false) => void (error ? toast.error(text, { duration: 9000 }) : toast.success(text))
/** Runs an action and shows its error to the user instead of losing it. */
export const attempt = async (fn: () => Promise<unknown> | unknown) => {
  try { await fn() } catch (e) { notify(errorMessage(e), true) }
}

const toFlow = (s: OpenFlow): Flow => ({
  id: s.id, name: s.name,
  doc: {
    nodes: s.nodes.map(({ id, type, position, data }) => ({ id, type, position, data })),
    edges: s.edges.map(({ id, source, target, sourceHandle, targetHandle }) => ({ id, source, target, sourceHandle, targetHandle })),
    variables: s.variables, parallel: s.parallel,
  },
})

const saveTimers = new Map<string, ReturnType<typeof setTimeout>>()
const lastSaved = new Map<string, string>()
export async function flush(id = get().id) {
  clearTimeout(saveTimers.get(id))
  const s = loaded(id)
  if (!s?.id) return
  const flow = toFlow(s)
  const text = JSON.stringify(flow)
  if (text === lastSaved.get(id)) return update(id, () => ({ saving: 'saved' }))
  update(id, () => ({ saving: 'saving' }))
  try {
    await api.saveFlow(flow)
    lastSaved.set(id, text)
    update(id, () => ({ saving: 'saved' }))
    set((x) => ({ flows: x.flows.map((f) => (f.id === id ? { ...f, name: flow.name } : f)) }))
  } catch (e) {
    update(id, () => ({ saving: 'error' }))
    throw e
  }
}
useStore.subscribe((s, p) => {
  if (s.id !== p.id || !s.id) return
  if (s.nodes === p.nodes && s.edges === p.edges && s.variables === p.variables && s.name === p.name && s.parallel === p.parallel) return
  const { id } = s
  clearTimeout(saveTimers.get(id))
  saveTimers.set(id, setTimeout(() => void attempt(() => flush(id)), 600))
})

let savedGlobals = '[]'
let globalsTimer: ReturnType<typeof setTimeout> | undefined
const globalsChanged = () => JSON.stringify(get().globals) !== savedGlobals
async function flushGlobals() {
  clearTimeout(globalsTimer)
  if (!globalsChanged()) return
  const { globals } = get()
  await api.saveGlobals(globals)
  savedGlobals = JSON.stringify(globals)
}
useStore.subscribe((s, p) => {
  if (s.globals === p.globals) return
  clearTimeout(globalsTimer)
  globalsTimer = setTimeout(() => void attempt(flushGlobals), 600)
})
/** Saves everything that a run or an export of this flow can read, because it may run other flows that are open. */
export const flushAll = (id = get().id) => Promise.all([flush(id), flushGlobals(), ...[get().id, ...Object.keys(get().parked)].filter((x) => x && x !== id).map((x) => attempt(() => flush(x)))])
/** What the open flow can run, and what runs it. */
export async function loadLinks(id = get().id) {
  await flushAll(id)
  return api.links(id, get().environment)
}
/** The variables the open flow runs with: its own and the global ones, for the chosen environment. */
export function useAllVariables() {
  const own = useStore((s) => s.variables)
  const globals = useStore((s) => s.globals)
  const environment = useStore((s) => s.environment)
  return useMemo(() => runVariables(own, globals, environment), [own, globals, environment])
}

const ENVIRONMENT = 'flowprobe-environment'
export function pickEnvironment(environment: string) {
  localStorage.setItem(ENVIRONMENT, environment)
  set({ environment })
}
/** The server also deletes the values of environments that are gone, so the open flows have to forget them too. */
export async function saveEnvironments(list: Environment[]) {
  const open = () => [get(), ...Object.values(get().parked)].map((f) => f.id).filter(Boolean)
  await Promise.all([...open().map((id) => flush(id)), flushGlobals()])
  const environments = await api.saveEnvironments(list)
  const keep = (id: string) => (environments.some((e) => e.id === id) ? id : undefined)
  for (const id of open()) update(id, (f) => ({ variables: mapKeys(f.variables, keep) }))
  set((s) => ({ environments, globals: mapKeys(s.globals, keep) }))
  if (!keep(get().environment)) pickEnvironment('')
  await Promise.all([...open().map((id) => flush(id)), flushGlobals()])
}

window.addEventListener('beforeunload', (e) => {
  const s = get()
  if (globalsChanged()) {
    void attempt(flushGlobals)
    e.preventDefault()
  }
  for (const f of [s, ...Object.values(s.parked)]) {
    if (!f.id || JSON.stringify(toFlow(f)) === lastSaved.get(f.id)) continue
    void attempt(() => flush(f.id))
    e.preventDefault()
  }
})

const TABS = 'flowprobe-tabs'
const ACTIVE = 'flowprobe-flow'
const readTabs = (): string[] => {
  try { return JSON.parse(localStorage.getItem(TABS) ?? '[]') } catch { return [] }
}
useStore.subscribe((s, p) => {
  if (s.tabs !== p.tabs) localStorage.setItem(TABS, JSON.stringify(s.tabs))
  if (s.id !== p.id) localStorage.setItem(ACTIVE, s.id)
})

function fresh({ id, name, doc: { nodes, edges, variables, parallel } }: Flow): OpenFlow {
  const flow = { ...blank, id, name, nodes, edges, variables, parallel }
  lastSaved.set(id, JSON.stringify(toFlow(flow)))
  return flow
}
/** Puts a flow on screen, or none for `blank`, and parks the one that was there. A run in a parked flow continues. */
function show(flow: OpenFlow) {
  const before = get().id
  set((s) => {
    const { [flow.id]: _, ...parked } = s.parked
    if (s.id && s.id !== flow.id && (s.tabs.includes(s.id) || s.running)) {
      const { ready, flows, collections, globals, environments, environment, tabs, parked: __, ...current } = s
      parked[s.id] = current
    }
    return { ...flow, parked, tabs: !flow.id || s.tabs.includes(flow.id) ? s.tabs : [...s.tabs, flow.id] }
  })
  if (before) void attempt(() => flush(before))
  if (flow.id) void attempt(() => refreshRuns(flow.id))
  // A flow that was parked still has them, without masked secrets.
  if (flow.id && !Object.keys(flow.lastSent).length) void attempt(async () => {
    const saved = await api.responses(flow.id)
    update(flow.id, (s) => ({ lastSent: { ...saved, ...s.lastSent } }))
  })
}
/** Forgets a closed flow, unless it is still running. */
const forget = (id: string) => set((s) => {
  if (s.tabs.includes(id) || !s.parked[id] || s.parked[id].running) return s
  const { [id]: _, ...parked } = s.parked
  return { parked }
})

export const refreshRuns = async (id = get().id) => {
  const runs = await api.runs(id)
  update(id, () => ({ runs }))
  set((s) => ({ flows: s.flows.map((f) => (f.id === id ? { ...f, lastRun: runs[0]?.status ?? null } : f)) }))
}
export async function refresh() {
  const before = get().globals
  const unsaved = globalsChanged()
  const { globals, ...rest } = await api.state()
  set(rest)
  // What is being typed is newer than the answer.
  if (unsaved || get().globals !== before) return
  savedGlobals = JSON.stringify(globals)
  set({ globals })
}
export async function editCollection(id: string, edit: LibraryEdit) {
  await api.editCollection(id, edit)
  await refresh()
}

export async function boot() {
  await refresh()
  const { flows, environments } = get()
  const chosen = localStorage.getItem(ENVIRONMENT) ?? ''
  if (environments.some((e) => e.id === chosen)) set({ environment: chosen })
  const exists = (id: string | null) => flows.some((f) => f.id === id)
  const firstVisit = localStorage.getItem(TABS) === null
  set({ tabs: readTabs().filter(exists) })
  const last = localStorage.getItem(ACTIVE)
  const pick = exists(last) ? last : (get().tabs[0] ?? (firstVisit ? flows[0]?.id : undefined))
  if (pick) await openFlow(pick)
  set({ ready: true })
}
export async function openFlow(id: string) {
  if (!loaded(id)) {
    const flow = await api.flow(id)
    if (!loaded(id)) return show(fresh(flow))
  }
  if (get().id !== id) show(get().parked[id]!)
}
export async function addFlow(make: () => Promise<Flow>) {
  const flow = await make()
  await refresh()
  show(fresh(flow))
}
/** Replaces the blocks of a collection with those of a flow file. One undo step brings the old blocks back. */
export async function replaceBlocks(id: string, collectionId: string, text: string) {
  await openFlow(id)
  await flush(id)
  const flow = await api.importFlow(text, collectionId)
  await refresh()
  // A server from before this feature adds a copy instead. Its blocks and blank secrets must not replace the ones here.
  if (flow.id !== id) throw new Error(t('The server is older than this page, so it added a copy and changed nothing else. Restart Flowprobe and reload the page.'))
  const { nodes, edges, variables, parallel } = fresh(flow)
  update(id, (s) => ({ nodes, edges, variables, parallel, selected: null, undo: [...s.undo.slice(-49), { nodes: s.nodes, edges: s.edges }] }))
}
export const duplicateFlow = async (id: string) => {
  await flush(id)
  await addFlow(() => api.duplicateFlow(id))
}
export async function renameFlow(id: string, name: string) {
  if (loaded(id)) {
    update(id, () => ({ name }))
    await flush(id)
  } else await api.patchFlow(id, { name })
  await refresh()
}
export async function moveFlow(id: string, folder: string) {
  await api.patchFlow(id, { folder })
  await refresh()
}
/** Renames a folder, together with the folders inside it. An empty name moves its contents to the top. */
export async function moveFolder(from: string, to: string) {
  const inside = get().flows.filter((f) => f.folder === from || f.folder.startsWith(`${from} / `))
  try {
    await Promise.all(inside.map((f) => api.patchFlow(f.id, { folder: `${to} / ${f.folder.slice(from.length)}` })))
  } finally { await refresh() }
}

const neighbour = (tabs: string[], id: string) => {
  const i = tabs.indexOf(id)
  return tabs[i + 1] ?? tabs[i - 1]
}
export async function closeTab(id: string) {
  const next = neighbour(get().tabs, id)
  await flush(id)
  if (get().id === id) await (next ? openFlow(next) : show(blank))
  set((s) => ({ tabs: s.tabs.filter((x) => x !== id) }))
  forget(id)
}
export const moveTab = (id: string, to: string) => set((s) => {
  const at = s.tabs.indexOf(to)
  return id === to || at < 0 || !s.tabs.includes(id) ? s : { tabs: s.tabs.filter((x) => x !== id).toSpliced(at, 0, id) }
})
export async function removeFlow(id: string) {
  loaded(id)?.running?.abort()
  clearTimeout(saveTimers.get(id))
  await api.deleteFlow(id)
  await refresh()
  const next = neighbour(get().tabs, id)
  // Gone from the tabs and not running, so nothing keeps it or saves it again.
  update(id, () => ({ running: null }))
  set((s) => ({ tabs: s.tabs.filter((x) => x !== id) }))
  if (get().id !== id) forget(id)
  else if (next) await openFlow(next)
  else show(blank)
}
/** Reloads the open flows that a sync changed on the server. */
export async function afterImport(updated: string[]) {
  await refresh()
  for (const id of updated.filter(loaded)) {
    const { nodes, edges, variables, parallel } = fresh(await api.flow(id))
    update(id, () => ({ nodes, edges, variables, parallel, selected: null, undo: [] }))
  }
}

const snapshot = () => set((s) => ({ undo: [...s.undo.slice(-49), { nodes: s.nodes, edges: s.edges }] }))
export function undo() {
  const last = get().undo.at(-1)
  if (last) set((s) => ({ ...last, undo: s.undo.slice(0, -1), selected: last.nodes.some((n) => n.id === s.selected) ? s.selected : null }))
}

/** Lines up every block. One undo step brings the old places back. */
export function tidy(heightOf: (id: string) => number) {
  const { nodes, edges } = get()
  const places = arrange({ nodes, edges }, (n) => heightOf(n.id))
  const moved = nodes.some((n) => n.position.x !== places.get(n.id)!.x || n.position.y !== places.get(n.id)!.y)
  if (!moved) return
  snapshot()
  set({ nodes: nodes.map((n) => ({ ...n, position: places.get(n.id)! })) })
}

export const onNodesChange = (changes: NodeChangeset<FlowNode>) => set((s) => ({ nodes: changes.applyTo(s.nodes) }))
export const onEdgesChange = (changes: EdgeChangeset<FlowEdge>) => set((s) => ({ edges: changes.applyTo(s.edges) }))
export const beforeChange = snapshot
export function connect(c: Connection) {
  if (get().edges.some((e) => e.source === c.source && e.target === c.target && e.sourceHandle === c.sourceHandle)) return
  snapshot()
  set((s) => ({ edges: [...s.edges, { id: uid(), source: c.source, target: c.target, sourceHandle: c.sourceHandle, targetHandle: c.targetHandle }] }))
}

export function addNode(data: NodeData, position: { x: number; y: number }) {
  snapshot()
  const node: FlowNode = { id: uid(), type: data.kind, position, data }
  set((s) => ({ nodes: [...s.nodes.map((n) => ({ ...n, selected: false })), { ...node, selected: true } as FlowNode], selected: node.id }))
}
export function addOp(c: Collection, op: ImportedOp, position: { x: number; y: number }) {
  const { id, flows, collections, nodes, variables: current } = get()
  const homeId = flows.find((f) => f.id === id)?.collectionId
  const { request, variables, ...link } = placeOp(c, op, collections.find((x) => x.id === homeId), { nodes, variables: current })
  addNode(requestNode(op.name, request, link), position)
  if (variables.length) set((s) => ({ variables: [...s.variables, ...variables.map((v) => ({ id: uid(), ...v, secret: false }))] }))
}
/** The blocks of the open flow that already send this request. */
export function blocksFor(c: Collection, op: ImportedOp) {
  const { id, flows, nodes } = get()
  return blocksOf(c, op, flows.find((f) => f.id === id)?.collectionId, nodes)
}
export const selectBlock = (id: string) => set((s) => ({ nodes: s.nodes.map((n) => ({ ...n, selected: n.id === id }) as FlowNode), selected: id }))
export function duplicate(id: string) {
  const n = get().nodes.find((x) => x.id === id)
  if (n && n.data.kind !== 'start') addNode({ ...structuredClone(n.data), name: `${n.data.name} copy` }, { x: n.position.x + 40, y: n.position.y + 40 })
}
export function removeNode(id: string) {
  snapshot()
  set((s) => ({ nodes: s.nodes.filter((n) => n.id !== id), edges: s.edges.filter((e) => e.source !== id && e.target !== id), selected: null }))
}
export function patch<T extends NodeData>(id: string, change: Partial<T>) {
  set((s) => ({ nodes: s.nodes.map((n) => (n.id === id ? { ...n, data: { ...n.data, ...change } as NodeData } : n)) }))
}

// Browsers allow six connections to one server. One is kept free for saving.
const MAX_RUNNING = 5

/** The first row that did not pass is the one to look at. */
const showRows = (rows: RowResult[]) => {
  const row = Math.max(0, rows.findIndex((r) => r.status !== 'passed'))
  return { rows, row, rowCount: rows.length, steps: rows[row]?.steps ?? [] }
}
export const showRow = (row: number) => set((s) => (s.rows?.[row] && !s.running ? { row, steps: s.rows[row].steps } : s))

/** Runs the whole flow, only one block, or the flow once for each row of a data file. */
export async function run(only?: string, data?: Row[]) {
  const before = get()
  const { id } = before
  if (!id || before.running) return
  if (Object.values(before.parked).filter((f) => f.running).length >= MAX_RUNNING) return notify(t('Up to %n flows can run at the same time.', { n: MAX_RUNNING }), true)
  const controller = new AbortController()
  let at = new Date().toISOString()
  /** The next step belongs to a new row. */
  let fresh = false
  update(id, (s) => ({ running: controller, viewing: null, runId: only ? s.runId : null, steps: only ? s.steps.filter((x) => (x.inside ?? x).nodeId !== only) : [], summary: only ? s.summary : null, ...(!only && { rows: data ? [] : null, row: 0, rowCount: data?.length ?? 0 }) }))
  try {
    await flushAll(id)
    // A single block can reuse values and cookies from the last live run, such as an access token. One from another environment must not be sent there.
    const { environment } = before
    const name = before.environments.find((e) => e.id === environment)?.name
    const from = only && !before.viewing && before.summary?.environment === name ? before.summary : undefined
    const row = from && before.rows?.[before.row]
    const vars = (row ?? from)?.variables
    const start = new Set(runVariables(before.variables, before.globals, environment).map((v) => v.key))
    const carried = vars && { ...Object.fromEntries(Object.entries(vars).filter(([k]) => !start.has(k))), ...row?.values }
    await api.execute(id, { only, vars: carried, cookies: (row ?? from)?.cookies, environment, rows: data }, controller.signal, (e) => {
      if (e.type === 'row') {
        fresh = true
        update(id, (s) => ({ rows: [...(s.rows ?? []), e.row], row: (s.rows?.length ?? 0) + 1 }))
      } else if (e.type === 'step') {
        if (fresh) {
          at = new Date().toISOString()
          update(id, () => ({ steps: [] }))
          fresh = false
        }
        update(id, (s) => {
          const i = s.steps.findIndex((x) => x.id === e.step.id)
          const steps = i < 0 ? [...s.steps, e.step] : s.steps.with(i, e.step)
          if (!wasSent(e.step)) return { steps }
          const last = s.lastSent[e.step.nodeId]
          return { steps, lastSent: { ...s.lastSent, [e.step.nodeId]: { at, steps: [...(last?.at === at ? last.steps : []), e.step] } } }
        })
      } else {
        const { steps: _, ...summary } = e.result
        update(id, (s) => ({ summary: only ? { ...summary, status: s.summary?.status ?? summary.status, durationMs: s.summary?.durationMs ?? summary.durationMs } : summary, runId: e.runId ?? s.runId, ...(data && showRows(s.rows ?? [])) }))
      }
    })
    await refreshRuns(id)
  } catch (e) {
    if (controller.signal.aborted) {
      update(id, (s) => {
        const steps = s.steps.map((x): Step => (x.status === 'running' ? { ...x, status: 'fail', error: t('Stopped') } : x))
        const time = (list: Step[]) => list.reduce((t, x) => t + x.durationMs, 0)
        const summary: Summary = { status: 'stopped', startedAt: new Date().toISOString(), durationMs: time(steps), variables: {} }
        if (!data) return { steps, summary }
        const done = s.rows ?? []
        const rows = fresh || !data[done.length] ? done : [...done, { ...summary, steps, values: data[done.length] }]
        return { summary: { ...summary, durationMs: rows.reduce((t, r) => t + r.durationMs, 0) }, ...showRows(rows), rowCount: data.length }
      })
      // The server records a stopped run just after the connection closes.
      setTimeout(() => void attempt(() => refreshRuns(id)), 300)
    } else notify(errorMessage(e), true)
  } finally {
    update(id, () => ({ running: null }))
    forget(id)
  }
}
export async function openRun(r: RunSummary) {
  const { result, ...info } = await api.run(r.id)
  const { steps, rows, ...summary } = result
  update(r.flowId, () => ({ steps, rows: null, summary, ...(rows && showRows(rows)), viewing: info, runId: r.id }))
}
export const closeRun = () => set({ steps: [], summary: null, rows: null, viewing: null, runId: null })

// While developing, reload the page when this file changes. A live update would replace the store and leave it empty.
if (import.meta.hot) import.meta.hot.accept(() => location.reload())
