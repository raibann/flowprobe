import type { Cookie, CookieChange, CookieJar } from './cookies.ts'

export type KV = { id: string; key: string; value: string; enabled: boolean }
export type FormField = KV & { file?: { name: string; type: string; base64: string } }
export type BodyMode = 'none' | 'json' | 'text' | 'urlencoded' | 'form'
export type Body = { mode: BodyMode; text: string; fields: FormField[] }
export type RequestSpec = { method: string; url: string; query: KV[]; headers: KV[]; body: Body }

export type CheckSource = 'status' | 'time' | 'body' | 'header'
export type Op = 'eq' | 'neq' | 'contains' | 'exists' | 'missing' | 'lt' | 'gt' | 'matches'
export type Check = { id: string; source: CheckSource; path: string; op: Op; value: string }
export type Save = { id: string; variable: string; source: 'body' | 'header' | 'status' | 'cookie'; path: string }

/** A JSON Schema, reduced to what contract.ts checks. */
export type Schema = boolean | Record<string, any>
/** Schemas by the reference that points to them, such as "#/components/schemas/Order". */
export type Schemas = Record<string, Schema>
/** Response schemas by status: "200", "2XX" or "default". `loose` means that the body may also be something other than JSON. */
export type Responses = Record<string, { schema?: Schema; loose?: boolean }>

export type StartData = { kind: 'start' }
export type RequestData = {
  kind: 'request'
  name: string
  request: RequestSpec
  checks: Check[]
  saves: Save[]
  timeoutMs: number
  /** Sends the request again until every check passes. `tries` counts the first one too. */
  retry?: { tries: number; waitMs: number }
  /** Only in flow files: the sidebar folder, such as "Orders / Admin". */
  folder?: string
  /** Link to the imported endpoint, used when its collection is synced. */
  ref?: { collectionId: string; opKey: string; address?: string }
  /** The imported version this block was last merged with. */
  base?: RequestSpec
  /** The endpoint no longer exists in its collection. */
  missing?: boolean
  /** Does not compare responses with the API spec. */
  skipSpec?: boolean
  /** Sends no cookies from earlier responses, and keeps none for later requests. */
  skipCookies?: boolean
  /** Only in flow files and during a run: what the spec says about the responses. */
  responses?: Responses
}
export type ConditionData = { kind: 'condition'; name: string; left: string; op: Op; right: string }
export type LoopData = { kind: 'loop'; name: string; mode: 'count' | 'list'; source: string; item: string }
export type DelayData = { kind: 'delay'; name: string; ms: string }
/** A value that the other flow starts with, instead of its own. */
export type FlowInput = { id: string; variable: string; value: string }
/** Keeps the value that the other flow has in `from`, as `variable`. */
export type FlowSave = { id: string; variable: string; from: string }
/** Runs another flow, see flows.ts. */
export type FlowData = { kind: 'flow'; name: string; flowId: string; inputs: FlowInput[]; saves: FlowSave[] }
export type NodeData = StartData | RequestData | ConditionData | LoopData | DelayData | FlowData

export type FlowNode = { id: string; type: NodeData['kind']; position: { x: number; y: number }; data: NodeData }
export type FlowEdge = { id: string; source: string; target: string; sourceHandle?: string | null; targetHandle?: string | null }
/** `value` is the default. `values` holds the ones for environments, see environments.ts. */
export type Variable = { id: string; key: string; value: string; secret: boolean; values?: Record<string, string> }
export type Environment = { id: string; name: string }
export type FlowDoc = { nodes: FlowNode[]; edges: FlowEdge[]; variables: Variable[]; parallel: boolean; /** The ones that `responses` of the blocks refer to. */ schemas?: Schemas; /** Only in flow files and during a run: every flow that its blocks run, by id. */ flows?: Record<string, IncludedFlow> }
export type IncludedFlow = { name: string; doc: FlowDoc }
export type Flow = { id: string; name: string; doc: FlowDoc }
/** A collection as listed. It owns exactly one flow, whose id and name stand for both. Nested folders are written "Orders / Admin". */
export type FlowInfo = { id: string; collectionId: string; name: string; folder: string; lastRun: RunStatus | null }

export type SentRequest = { method: string; url: string; headers: [string, string][]; body?: string }
export type ResponseData = {
  status: number
  statusText: string
  headers: [string, string][]
  body: string
  /** Set for binary responses; `body` is then empty. */
  base64?: string
  size: number
}
export type CheckResult = { label: string; ok: boolean; actual: string }
export type Step = {
  id: string
  /** Starts with the ids of the flow blocks around it, so it never matches a block on the canvas. */
  nodeId: string
  name: string
  kind: NodeData['kind']
  /** Set for a step of a flow that a block runs: the block on the canvas, and the names of the blocks around the step. */
  inside?: { nodeId: string; path: string[] }
  iteration?: string
  status: 'running' | 'success' | 'fail'
  /** Output port the run followed. */
  port?: string
  durationMs: number
  request?: SentRequest
  response?: ResponseData
  checks?: CheckResult[]
  saved?: Record<string, unknown>
  /** What the response, and any redirect before it, did to the cookies of the run. */
  cookies?: CookieChange[]
  detail?: string
  error?: string
}
/** The last time a request block was sent. A block in a loop has a step for each iteration. */
export type LastSent = { at: string; steps: Step[] }
export type RunStatus = 'passed' | 'failed' | 'stopped'
export type RunResult = {
  status: RunStatus
  /** Name of the environment, unless the default values were used. */
  environment?: string
  error?: string
  startedAt: string
  durationMs: number
  steps: Step[]
  variables: Record<string, unknown>
  /** The cookies at the end, for a single block that is sent next. Never stored. */
  cookies?: Cookie[]
  /** Values that went into or came out of a secret variable of another flow. Never stored. */
  secrets?: string[]
  /** Set when a data file was used. The steps are in the rows then. */
  rows?: RowResult[]
}
/** One line of a data file: values by variable name. */
export type Row = Record<string, unknown>
export type RowResult = RunResult & { values: Row }
/** Steps belong to the row that ends next. */
export type RunEvent = { type: 'step'; step: Step } | { type: 'row'; row: RowResult } | { type: 'end'; result: RunResult; runId?: string }

export type PreparedRequest = {
  method: string
  url: string
  headers: [string, string][]
  body?: { type: 'text'; text: string } | { type: 'form'; fields: { key: string; value: string; file?: FormField['file'] }[] }
  timeoutMs: number
}
/** Adds the cookies in `jar` to the request, and keeps those that come back, also from redirects. */
export type Sender = (req: PreparedRequest, signal: AbortSignal, jar?: CookieJar, onCookies?: (changes: CookieChange[]) => void) => Promise<ResponseData>

/** The flags mark changes made in the sidebar, which a sync must keep. `own` is a copy that no spec contains. */
export type ImportedOp = { opKey: string; name: string; folder: string; request: RequestSpec; responses?: Responses; renamed?: boolean; moved?: boolean; own?: boolean }
export type ImportedCollection = {
  name: string
  kind: 'openapi' | 'postman'
  variables: { key: string; value: string }[]
  ops: ImportedOp[]
  /** The ones that `responses` of the requests refer to. */
  schemas?: Schemas
  /** Does not compare the responses of any of its requests with the API spec. */
  skipSpec?: boolean
  /** Kept so they can be restored, and stay away after a sync. */
  deleted?: ImportedOp[]
  warnings: string[]
}
export type Collection = ImportedCollection & { id: string; sourceUrl: string | null; updatedAt: string }
export type OpChange = { opKey: string; name: string; method: string; changes: string[]; usedIn: string[] }
export type SyncPreview = { name: string; added: OpChange[]; changed: OpChange[]; removed: OpChange[]; unchanged: number; warnings: string[] }
export type RunSummary = { id: string; flowId: string; flowName: string; status: RunStatus; startedAt: string; durationMs: number; trigger: 'app' | 'cli'; environment: string | null; rows: number | null }
