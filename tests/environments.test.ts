import { expect, test } from 'vitest'
import { openStore } from '../server/db.ts'
import { environmentProblem, forEnvironment, requireEnvironment, runVariables, setEnvValue } from '../shared/environments.ts'
import { runFlow } from '../shared/engine.ts'
import { exportFlow, importFlow, replaceFlow } from '../shared/flowfile.ts'
import { redact } from '../shared/redact.ts'
import { report } from '../shared/report.ts'
import type { Flow, Variable } from '../shared/types.ts'
import { emptyRequest, requestNode } from '../shared/util.ts'
import { validateFlow } from '../shared/validate.ts'

const v = (key: string, value: string, values?: Record<string, string>, secret = false): Variable => ({ id: key, key, value, secret, ...(values && { values }) })
const flow = (url: string, variables: Variable[]): Flow => ({
  id: 'f', name: 'F', doc: {
    nodes: [{ id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { kind: 'start' } }, { id: 'a', type: 'request', position: { x: 200, y: 0 }, data: requestNode('A', { ...emptyRequest(), url }) }],
    edges: [{ id: 'e', source: 'start', sourceHandle: 'out', target: 'a', targetHandle: 'in' }], variables, parallel: false,
  },
})
const pairs = (list: Variable[]) => Object.fromEntries(list.map((x) => [x.key, x.value]))
const [staging, live] = [{ id: 's1', name: 'Staging' }, { id: 'p1', name: 'Production' }]

test('an environment replaces the values it has, and the rest keep their default', () => {
  const list = [v('host', 'local', { s1: 'stage' }), v('user', 'me')]
  expect(pairs(forEnvironment(list, 's1'))).toEqual({ host: 'stage', user: 'me' })
  expect(pairs(forEnvironment(list, ''))).toEqual({ host: 'local', user: 'me' })
  expect(pairs(forEnvironment(list, 'constructor'))).toEqual({ host: 'local', user: 'me' })
  expect(forEnvironment(list, 's1')[0]).not.toHaveProperty('values')
})

test('a collection wins over a global variable, and falls back to its value for the same environment', () => {
  const globals = [v('host', 'g', { s1: 'g-stage' }), v('key', 'k', { s1: 'k-stage' }), v('only', '', { s1: 'x' })]
  expect(pairs(runVariables([v('host', 'own'), v('key', '')], globals, 's1'))).toEqual({ host: 'own', key: 'k-stage', only: 'x' })
  expect(pairs(runVariables([v('host', '', { s1: 'own-stage' })], globals, 's1')).host).toBe('own-stage')
  expect(pairs(runVariables([v('host', '', { s1: 'own-stage' })], globals, '')).host).toBe('g')
})

test('emptying a value removes it', () => {
  const both = setEnvValue(v('a', 'x', { s1: 'y' }), 'p1', 'z')
  expect(both.values).toEqual({ s1: 'y', p1: 'z' })
  expect(setEnvValue(setEnvValue(both, 's1', ''), 'p1', '')).toEqual(v('a', 'x'))
})

test('names are found in any case, and must be there and unique', () => {
  expect(requireEnvironment([staging, live], 'staging')).toBe(staging)
  expect(() => requireEnvironment([staging, live], 'test')).toThrow('No environment called "test". There is: Staging, Production.')
  expect(environmentProblem([staging, live])).toBeUndefined()
  expect(environmentProblem([staging, { id: 'x', name: 'staging ' }])).toBe('double')
  expect(environmentProblem([{ id: 'x', name: ' ' }])).toBe('empty')
})

test('a run uses the values, names the environment, and masks its secrets', async () => {
  const variables = runVariables([v('host', 'http://local', { s1: 'http://stage' }), v('code', 'local-code', { s1: 'hunter2-stage' }, true)], [], 's1')
  const urls: string[] = []
  const { doc } = flow('{{host}}/{{code}}', variables)
  const result = redact(await runFlow({ doc, environment: 'Staging', send: async (r) => { urls.push(r.url); return { status: 200, statusText: '', headers: [], body: '', size: 0 } } }), variables)
  expect(urls).toEqual(['http://stage/hunter2-stage'])
  expect(JSON.stringify(result)).not.toContain('hunter2')
  for (const format of ['json', 'junit', 'html'] as const) expect(report(format, 'F', result)).toContain('Staging')
})

test('a flow file names the environments, without secrets, and gets the ones of the other computer', () => {
  const text = exportFlow(flow('{{host}}/{{code}}', [v('host', 'http://local', { s1: 'http://{{sub}}', gone: 'old' }), v('code', '', { s1: 'hunter2' }, true)]), [], [v('sub', 'x', { p1: 'y' })], [staging, live])
  expect(text).not.toContain('hunter2')
  expect(importFlow(text).doc.variables.map((x) => [x.key, x.values])).toEqual([['host', { Staging: 'http://{{sub}}' }], ['code', undefined], ['sub', { Production: 'y' }]])

  const s = openStore(':memory:')
  s.saveEnvironments([{ id: 'mine', name: 'STAGING' }])
  const adopted = s.adoptEnvironments(importFlow(text))
  expect(s.environments()).toEqual([{ id: 'mine', name: 'STAGING' }, { id: expect.any(String), name: 'Production' }])
  expect(adopted.doc.variables[0].values).toEqual({ mine: 'http://{{sub}}' })
  s.close()
})

test('updating a collection from a file keeps the values that are set', () => {
  const c = { id: 'c', name: 'F', kind: 'openapi' as const, variables: [], ops: [], warnings: [], sourceUrl: null, updatedAt: '' }
  const { flow: next } = replaceFlow(flow('', [v('host', 'mine', { s1: 'my-stage' })]), c, flow('', [v('host', 'theirs', { s1: 'their-stage', p1: 'live' })]))
  expect(next.doc.variables[0]).toMatchObject({ value: 'mine', values: { s1: 'my-stage', p1: 'live' } })
})

test('checks the values in a flow file', () => {
  const check = (variables: unknown) => validateFlow(exportFlow(flow('{{host}}/a', [])).replace('"variables": []', `"variables": ${JSON.stringify(variables)}`))
  expect(check([v('host', '', { Staging: 'http://stage' })])).toEqual({ errors: [], warnings: [] })
  expect(check([{ ...v('host', 'http://h'), values: { Staging: 1 } }])).toMatchObject({ broken: true, errors: ['variables[0].values.Staging must be a string.'] })
  expect(check([v('host', 'http://h', { Staging: 'http://{{nope}}' })]).errors[0]).toContain('{{nope}}')
})

test('deleting an environment deletes its values everywhere, and runs keep its name', () => {
  const s = openStore(':memory:')
  s.saveEnvironments([staging, live])
  s.create(flow('', [v('a', 'x', { s1: 'secret', p1: 'z' }), v('b', 'y', { s1: 'secret' })]))
  s.saveGlobals([v('g', '', { s1: 'secret' })])
  s.saveRun(s.flow('f')!, { status: 'passed', environment: 'Staging', startedAt: '2026-01-01', durationMs: 1, steps: [], variables: {} }, 'app')
  s.saveEnvironments([live])
  expect(s.flow('f')!.doc.variables).toEqual([v('a', 'x', { p1: 'z' }), v('b', 'y')])
  expect(s.globals()).toEqual([v('g', '')])
  expect(s.runs('f')[0].environment).toBe('Staging')
  s.close()
})
