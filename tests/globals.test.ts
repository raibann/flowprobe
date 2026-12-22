import { expect, test } from 'vitest'
import { runFlow } from '../shared/engine.ts'
import { exportFlow, importFlow } from '../shared/flowfile.ts'
import { redact } from '../shared/redact.ts'
import { withGlobals } from '../shared/template.ts'
import type { Flow, Variable } from '../shared/types.ts'
import { emptyRequest, requestNode } from '../shared/util.ts'
import { validateFlow } from '../shared/validate.ts'

const v = (key: string, value: string, secret = false): Variable => ({ id: key, key, value, secret })
const flow = (url: string, variables: Variable[]): Flow => ({
  id: 'f', name: 'F', doc: {
    nodes: [{ id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { kind: 'start' } }, { id: 'a', type: 'request', position: { x: 200, y: 0 }, data: requestNode('A', { ...emptyRequest(), url }) }],
    edges: [{ id: 'e', source: 'start', sourceHandle: 'out', target: 'a', targetHandle: 'in' }], variables, parallel: false,
  },
})

test('a collection keeps its own value, and an empty one falls back to the global value', () => {
  const merged = withGlobals([v('host', 'own'), v('key', '', true)], [v('host', 'global'), v('key', 'shared'), v('extra', 'x')])
  expect(merged.map((x) => [x.key, x.value, x.secret])).toEqual([['host', 'own', false], ['key', 'shared', true], ['extra', 'x', false]])
})

test('a run uses global variables, and masks the secret ones', async () => {
  const globals = [v('host', 'http://global'), v('code', 'hunter2-secret', true)]
  const { doc } = flow('{{host}}/{{code}}', [])
  const variables = withGlobals(doc.variables, globals)
  const urls: string[] = []
  const result = await runFlow({ doc: { ...doc, variables }, send: async (r) => { urls.push(r.url); return { status: 200, statusText: '', headers: [], body: '', size: 0, durationMs: 0 } as never } })
  expect(urls).toEqual(['http://global/hunter2-secret'])
  expect(JSON.stringify(redact(result, variables))).not.toContain('hunter2')
})

test('an exported flow brings the global variables it uses, also through other variables, without secrets', () => {
  const globals = [v('base', 'http://{{host}}'), v('host', 'h'), v('code', 'hunter2-secret', true), v('unused', 'u')]
  const text = exportFlow(flow('{{base}}/{{code}}', []), [], globals)
  expect(importFlow(text).doc.variables.map((x) => [x.key, x.value])).toEqual([['base', 'http://{{host}}'], ['host', 'h'], ['code', '']])
  expect(text).not.toContain('hunter2')
})

test('a flow file may rely on global variables of this computer', () => {
  const text = exportFlow(flow('{{base}}/a', []))
  expect(validateFlow(text).errors).toHaveLength(1)
  expect(validateFlow(text, [v('base', '')]).errors).toHaveLength(1)
  const { errors, warnings } = validateFlow(text, [v('base', 'http://h')])
  expect(errors).toEqual([])
  expect(warnings).toEqual([expect.stringContaining('global variables of this computer: base')])
})
