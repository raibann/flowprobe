import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { findEnvironment, mapKeys } from '../shared/environments.ts'
import { splitFlows, unpackFlow } from '../shared/flowfile.ts'
import type { Collection, Environment, Flow, FlowInfo, ImportedCollection, LastSent, RunResult, RunSummary, Variable } from '../shared/types.ts'
import { startDoc, uid, wasSent } from '../shared/util.ts'

const KEEP_RUNS = 100

const EMPTY: Omit<ImportedCollection, 'name'> = { kind: 'openapi', variables: [], ops: [], warnings: [] }

export type Store = ReturnType<typeof openStore>

export function openStore(path: string) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
  const db = new DatabaseSync(path)
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS flows (id TEXT PRIMARY KEY, name TEXT NOT NULL, doc TEXT NOT NULL, updated_at TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS collections (id TEXT PRIMARY KEY, name TEXT NOT NULL, source_url TEXT, content TEXT NOT NULL, updated_at TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS runs (
      id TEXT PRIMARY KEY, flow_id TEXT NOT NULL REFERENCES flows(id) ON DELETE CASCADE, flow_name TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('passed','failed','stopped')), started_at TEXT NOT NULL,
      duration_ms INTEGER NOT NULL, source TEXT NOT NULL CHECK (source IN ('app','cli')), result TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS responses (
      flow_id TEXT NOT NULL REFERENCES flows(id) ON DELETE CASCADE, node_id TEXT NOT NULL, at TEXT NOT NULL, steps TEXT NOT NULL, PRIMARY KEY (flow_id, node_id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
    CREATE INDEX IF NOT EXISTS runs_by_flow ON runs(flow_id, started_at DESC);
  `)
  const columns = new Set(db.prepare('PRAGMA table_info(flows)').all().map((c) => c.name))
  if (!columns.has('folder')) db.exec("ALTER TABLE flows ADD COLUMN folder TEXT NOT NULL DEFAULT ''")
  if (!db.prepare('PRAGMA table_info(runs)').all().some((c) => c.name === 'environment')) db.exec('ALTER TABLE runs ADD COLUMN environment TEXT')
  if (!db.prepare('PRAGMA table_info(runs)').all().some((c) => c.name === 'row_count')) db.exec('ALTER TABLE runs ADD COLUMN row_count INTEGER')
  const now = () => new Date().toISOString()
  const toFlow = (r: any): Flow => ({ id: r.id, name: r.name, doc: JSON.parse(r.doc) })
  const toCollection = (r: any): Collection => ({ ...JSON.parse(r.content), id: r.id, name: r.name, sourceUrl: r.source_url, updatedAt: r.updated_at })
  const RUN_COLUMNS = 'id, flow_id AS flowId, flow_name AS flowName, status, started_at AS startedAt, duration_ms AS durationMs, source AS "trigger", environment, row_count AS rows'

  const insertFlow = (f: Flow, collectionId: string, folder = '') =>
    void db.prepare('INSERT INTO flows (id, name, doc, updated_at, folder, collection_id) VALUES (?,?,?,?,?,?)').run(f.id, f.name, JSON.stringify(f.doc), now(), folder, collectionId)

  const setting = <T>(key: string, fallback: T): T => {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined
    return row ? JSON.parse(row.value) : fallback
  }
  const saveSetting = (key: string, value: unknown) =>
    void db.prepare('INSERT INTO settings VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value))

  const store = {
    close: () => db.close(),
    /** True once per database, so a demo the user deleted never comes back. */
    firstStart() {
      const first = (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version === 0
      db.exec('PRAGMA user_version = 1')
      return first
    },
    transaction<T>(fn: () => T): T {
      if (db.isTransaction) return fn()
      db.exec('BEGIN IMMEDIATE')
      try {
        const out = fn()
        db.exec('COMMIT')
        return out
      } catch (e) {
        db.exec('ROLLBACK')
        throw e
      }
    },
    flows: () => db.prepare('SELECT * FROM flows ORDER BY name COLLATE NOCASE').all().map(toFlow),
    /** The name itself, or with a number when another flow has it. */
    freeName(name: string) {
      const taken = new Set(store.flowList().map((f) => f.name.toLowerCase()))
      let free = name
      for (let i = 2; taken.has(free.toLowerCase()); i++) free = `${name} ${i}`
      return free
    },
    flowList: () => db.prepare(`SELECT id, collection_id AS collectionId, name, folder, (SELECT status FROM runs WHERE flow_id = flows.id ORDER BY started_at DESC LIMIT 1) AS lastRun
      FROM flows ORDER BY name COLLATE NOCASE`).all() as unknown as FlowInfo[],
    flow: (id: string) => {
      const r = db.prepare('SELECT * FROM flows WHERE id = ?').get(id)
      return r && toFlow(r)
    },
    /** Saves an existing flow. One that was deleted meanwhile stays deleted. */
    saveFlow: (f: Flow) => void db.prepare('UPDATE flows SET name = ?, doc = ?, updated_at = ? WHERE id = ?').run(f.name, JSON.stringify(f.doc), now(), f.id),
    /** Adds a collection together with its flow. Without `content` the collection starts empty. */
    create(f: Flow, content?: ImportedCollection, sourceUrl: string | null = null, folder = '', collectionId = uid()) {
      store.transaction(() => {
        store.saveCollection(content ?? { ...EMPTY, name: f.name }, sourceUrl, collectionId)
        insertFlow(f, collectionId, folder)
      })
      return f
    },
    /** Changes only what is given. */
    patchFlow: (id: string, { name, folder }: { name?: string; folder?: string }) =>
      void db.prepare('UPDATE flows SET name = COALESCE(?, name), folder = COALESCE(?, folder) WHERE id = ?').run(name ?? null, folder ?? null, id),
    /** Copies a collection and its flow into the same folder, without the run history. */
    duplicate(id: string): Flow | undefined {
      const info = store.flowList().find((f) => f.id === id)
      const flow = store.flow(id)
      if (!info || !flow) return undefined
      const collectionId = uid()
      // Blocks follow the copy. Those shared from other collections keep their link.
      const nodes = flow.doc.nodes.map((n) => (n.data.kind === 'request' && n.data.ref?.collectionId === info.collectionId ? { ...n, data: { ...n.data, ref: { ...n.data.ref, collectionId } } } : n))
      const { id: _, sourceUrl, updatedAt: __, ...content } = store.collection(info.collectionId)!
      return store.create({ id: uid(), name: `${flow.name} copy`, doc: { ...flow.doc, nodes } }, content, sourceUrl, info.folder, collectionId)
    },
    /** Deletes the collection of a flow, and with it the flow and its runs. */
    remove: (id: string) => void db.prepare('DELETE FROM collections WHERE id = (SELECT collection_id FROM flows WHERE id = ?)').run(id),
    collections: () => db.prepare('SELECT * FROM collections ORDER BY name COLLATE NOCASE').all().map(toCollection),
    collection: (id: string) => {
      const r = db.prepare('SELECT * FROM collections WHERE id = ?').get(id)
      return r && toCollection(r)
    },
    saveCollection(c: ImportedCollection, sourceUrl: string | null, id = uid()) {
      const { name, ...content } = c
      db.prepare('INSERT INTO collections VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name = excluded.name, source_url = excluded.source_url, content = excluded.content, updated_at = excluded.updated_at')
        .run(id, name, sourceUrl, JSON.stringify(content), now())
      return id
    },
    /** Variables that every collection can use. */
    globals: (): Variable[] => setting('globals', []),
    saveGlobals: (list: Variable[]) => saveSetting('globals', list),
    environments: (): Environment[] => setting('environments', []),
    /** Values of environments that are gone are deleted everywhere, because they may be secrets. */
    saveEnvironments: (list: Environment[]) => store.transaction(() => {
      saveSetting('environments', list)
      const keep = (id: string) => (list.some((e) => e.id === id) ? id : undefined)
      store.saveGlobals(mapKeys(store.globals(), keep))
      for (const f of store.flows()) {
        const variables = mapKeys(f.doc.variables, keep)
        if (JSON.stringify(variables) !== JSON.stringify(f.doc.variables)) store.saveFlow({ ...f, doc: { ...f.doc, variables } })
      }
    }),
    /** Links the environments named in a flow file to the ones here, and adds those that are missing. */
    adoptEnvironments(f: Flow): Flow {
      const list = store.environments()
      const before = list.length
      const variables = mapKeys(f.doc.variables, (name) => {
        if (!name.trim()) return undefined
        const hit = findEnvironment(list, name) ?? { id: uid(), name: name.trim() }
        if (!list.includes(hit)) list.push(hit)
        return hit.id
      })
      if (list.length > before) saveSetting('environments', list)
      return { ...f, doc: { ...f.doc, variables } }
    },
    /** Adds the flows that an imported flow runs and that are not here yet, each as a collection of its own. */
    addInnerFlows(given: Flow): { flow: Flow; added: string[] } {
      const { flow, added } = splitFlows(given, (id) => Boolean(store.flow(id)))
      return { flow, added: added.map((f) => store.addImported(f).name) }
    },
    /** Adds a flow from a file as a new collection. */
    addImported(given: Flow): Flow {
      const id = uid()
      const { flow, content } = unpackFlow({ ...store.adoptEnvironments(given), name: store.freeName(given.name) }, id)
      return store.create(flow, content, null, '', id)
    },
    runs: (flowId: string) => db.prepare(`SELECT ${RUN_COLUMNS} FROM runs WHERE flow_id = ? ORDER BY started_at DESC LIMIT ${KEEP_RUNS}`).all(flowId) as unknown as RunSummary[],
    run: (id: string) => {
      const r = db.prepare(`SELECT ${RUN_COLUMNS}, result FROM runs WHERE id = ?`).get(id) as any
      if (!r) return undefined
      const { result, ...summary } = r
      return { ...(summary as RunSummary), result: JSON.parse(result) as RunResult }
    },
    /** The last response of each block, by block id. */
    responses: (flowId: string): Record<string, LastSent> =>
      Object.fromEntries(db.prepare('SELECT node_id, at, steps FROM responses WHERE flow_id = ?').all(flowId).map((r) => [r.node_id, { at: r.at as string, steps: JSON.parse(r.steps as string) }])),
    /** Keeps the responses of an already redacted result. Blocks that were not sent keep the one they had. */
    keepResponses(flow: Flow, result: RunResult) {
      const sent = Map.groupBy(result.steps.filter(wasSent), (s) => s.nodeId)
      for (const [nodeId, steps] of sent) {
        db.prepare('INSERT INTO responses VALUES (?,?,?,?) ON CONFLICT(flow_id, node_id) DO UPDATE SET at = excluded.at, steps = excluded.steps').run(flow.id, nodeId, result.startedAt, JSON.stringify(steps))
      }
      // Blocks that were deleted since.
      db.prepare('DELETE FROM responses WHERE flow_id = ? AND node_id NOT IN (SELECT value FROM json_each(?))').run(flow.id, JSON.stringify([...flow.doc.nodes.map((n) => n.id), ...sent.keys()]))
    },
    /** Stores an already redacted result and drops the oldest runs of the flow. */
    saveRun(flow: Flow, result: RunResult, trigger: RunSummary['trigger']) {
      const id = uid()
      db.prepare('INSERT INTO runs (id, flow_id, flow_name, status, started_at, duration_ms, source, result, environment, row_count) VALUES (?,?,?,?,?,?,?,?,?,?)').run(id, flow.id, flow.name, result.status, result.startedAt, result.durationMs, trigger, JSON.stringify(result), result.environment ?? null, result.rows?.length ?? null)
      db.prepare('DELETE FROM runs WHERE flow_id = ?1 AND id NOT IN (SELECT id FROM runs WHERE flow_id = ?1 ORDER BY started_at DESC LIMIT ?2)').run(flow.id, KEEP_RUNS)
      store.keepResponses(flow, result.rows?.findLast((r) => r.steps.length) ?? result)
      return id
    },
    /** Deletes the run history, and with it the last responses. */
    deleteRuns(flowId: string) {
      db.prepare('DELETE FROM runs WHERE flow_id = ?').run(flowId)
      db.prepare('DELETE FROM responses WHERE flow_id = ?').run(flowId)
    },
  }
  // Databases from before each collection owned one flow.
  if (!columns.has('collection_id')) store.transaction(() => {
    db.exec('ALTER TABLE flows ADD COLUMN collection_id TEXT REFERENCES collections(id) ON DELETE CASCADE')
    const free = new Set(store.collections().map((c) => c.id))
    for (const f of store.flows()) {
      // A flow goes to the free collection it uses most, or else gets an empty one.
      const uses = new Map<string, number>()
      for (const { data } of f.doc.nodes) if (data.kind === 'request' && data.ref && free.has(data.ref.collectionId)) uses.set(data.ref.collectionId, (uses.get(data.ref.collectionId) ?? 0) + 1)
      const id = [...uses].sort((a, b) => b[1] - a[1])[0]?.[0] ?? store.saveCollection({ ...EMPTY, name: f.name }, null)
      free.delete(id)
      db.prepare('UPDATE flows SET collection_id = ? WHERE id = ?').run(id, f.id)
    }
    for (const c of store.collections()) if (free.has(c.id)) insertFlow({ id: uid(), name: c.name, doc: startDoc() }, c.id)
  })
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS one_flow_per_collection ON flows(collection_id)')
  return store
}
