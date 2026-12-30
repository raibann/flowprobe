import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { demoFlow, demoSpec } from '../server/demo.ts'
import { exportFlow } from '../shared/flowfile.ts'
import { parseOpenApi } from '../shared/openapi.ts'
import type { FlowDoc, FlowNode, NodeData, RequestData } from '../shared/types.ts'
import { emptyRequest, requestNode } from '../shared/util.ts'
import { validateFlow } from '../shared/validate.ts'

const req = (name: string, path = '', extra: Partial<RequestData> = {}) => requestNode(name, { ...emptyRequest(), url: `{{baseUrl}}/${path}` }, extra)
const save = (variable: string) => ({ id: variable, variable, source: 'body' as const, path: variable })
function check(nodes: Record<string, [NodeData, number?]>, edges: string[], extra: Partial<FlowDoc> = {}) {
  const doc: FlowDoc = {
    nodes: [{ id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { kind: 'start' } }, ...Object.entries(nodes).map(([id, [data, y = 0]]): FlowNode => ({ id, type: data.kind, position: { x: 0, y }, data }))],
    edges: edges.map((e) => { const [source, sourceHandle, target] = e.split(' '); return { id: e, source, sourceHandle, target, targetHandle: 'in' } }),
    variables: [{ id: 'b', key: 'baseUrl', value: 'http://t', secret: false }], parallel: false, ...extra,
  }
  return validateFlow(JSON.stringify({ flowprobe: 1, name: 'F', doc }))
}
const clean = { errors: [], warnings: [] }

describe('flow file validation', () => {
  it('accepts an exported flow and names the secrets that need a value', () => {
    const c = parseOpenApi(JSON.stringify(demoSpec('http://t', false)))
    expect(validateFlow(exportFlow(demoFlow('c', c, 'http://t')))).toEqual({ errors: [], warnings: ['Set a value before running: adminPassword.'] })
  })
  it('accepts the example in the agent guide', () => {
    const guide = readFileSync(new URL('../docs/flow-file.md', import.meta.url), 'utf8')
    const example = /```json\r?\n([\s\S]+?)```/.exec(guide)![1]
    expect(validateFlow(example)).toEqual({ errors: [], warnings: ['Set a value before running: password.'] })
  })
  it('rejects files that are not flows', () => {
    expect(validateFlow('{').errors[0]).toMatch('not valid JSON')
    expect(validateFlow('{}').errors).toEqual(['This is not a Flowprobe flow file.'])
  })
  it('names the place of missing and wrong fields', () => {
    const { saves: _, ...data } = req('A', '', { checks: [{ id: 'c', source: 'status', path: '', op: 'equals' as 'eq', value: '200' }] })
    const { errors } = check({ a: [data as RequestData] }, ['start out a'])
    expect(errors).toEqual([expect.stringMatching(/^nodes\[1\]\.data\.checks\[0\]\.op must be one of: eq, /), 'nodes[1].data.saves must be a list.'])
    expect(validateFlow('{"flowprobe":1,"doc":{"nodes":[null,{"id":"a","type":"x"}],"edges":[1],"variables":[{}]}}').errors.length).toBeGreaterThan(5)
  })
  it('checks the number of tries', () => {
    const tries = (retry: unknown) => check({ a: [req('A', '', { retry: retry as RequestData['retry'] })] }, ['start out a'])
    expect(tries({ tries: 10, waitMs: 0 })).toEqual(clean)
    expect(tries({ tries: '10' })).toMatchObject({ broken: true, errors: ['nodes[1].data.retry.tries must be a number.', 'nodes[1].data.retry.waitMs must be a number.'] })
    expect(tries({ tries: 101, waitMs: 0 }).errors).toEqual(['"A": The number of tries must be a whole number from 1 to 100.'])
    expect(tries({ tries: 2, waitMs: -1 }).errors).toHaveLength(1)
  })
  it('finds broken connections', () => {
    expect(check({ a: [req('A')] }, ['start out a', 'a done a2']).errors).toEqual([
      'Edge "a done a2": sourceHandle of a request block must be success or fail, not "done".', 'Edge "a done a2" ends at "a2", which does not exist.'])
    expect(check({ a: [req('A')], b: [req('B')] }, ['start out a', 'a success b', 'b fail a']).errors[0]).toMatch('circular')
    expect(check({ a: [req('A')] }, [])).toEqual({ errors: ['Nothing is connected to Start.'], warnings: ['"A" is not connected to Start, so it never runs.'] })
  })
  it('follows the run order when it looks for saved variables', () => {
    const login = req('Login', '', { saves: [save('token')] })
    const use = req('Use', '{{token.id}}')
    const both = ['start out login', 'start out use']
    expect(check({ login: [login, 0], use: [use, 100] }, both)).toEqual(clean)
    expect(check({ login: [login, 100], use: [use, 0] }, both).errors).toEqual(['"Use" uses {{token.id}} before a block saves it.'])
    expect(check({ self: [req('Self', '{{token}}', { saves: [save('token')] })] }, ['start out self']).errors).toHaveLength(1)
  })
  it('finds unknown variables, also inside other variables', () => {
    expect(check({ a: [req('A', '{{nope}}/{{$randomEmail}}/{{$guid}}')] }, ['start out a']).errors).toEqual([
      '"A" uses {{nope}}, which is not in variables and is not saved by any block.', expect.stringMatching(/\$randomEmail\}\}, which is not built in/)])
    const variables = [{ id: 'b', key: 'baseUrl', value: '{{host}}', secret: false }]
    expect(check({ a: [req('A')] }, ['start out a'], { variables }).errors[0]).toMatch('Variable "baseUrl" uses {{host}}')
  })
  it('knows loop variables only inside the loop', () => {
    const loop: NodeData = { kind: 'loop', name: 'L', mode: 'count', source: '3', item: 'n' }
    const nodes = { loop: [loop], a: [req('A', '{{n}}/{{index}}')] } as Record<string, [NodeData]>
    expect(check(nodes, ['start out loop', 'loop each a'])).toEqual(clean)
    expect(check(nodes, ['start out loop', 'loop done a']).errors[0]).toMatch('only exists inside the loop')
  })
  it('lets a condition test for a missing variable', () => {
    const condition: NodeData = { kind: 'condition', name: 'C', left: '{{maybe}}', op: 'exists', right: '' }
    expect(check({ c: [condition] }, ['start out c'])).toEqual(clean)
  })
  it('checks addresses, bodies and secrets, without printing the secret', () => {
    const variables = [{ id: 'b', key: 'baseUrl', value: 'localhost:3000', secret: false }, { id: 'k', key: 'apiKey', value: 'hunter2', secret: true }]
    const data = req('A')
    data.request.body = { mode: 'json', text: '{\n"a": 1,\n}', fields: [] }
    const result = check({ a: [data] }, ['start out a'], { variables })
    expect(result.errors).toEqual(['"A": the URL must start with http:// or https://, but the value of {{baseUrl}} does not.'])
    expect(result.warnings).toHaveLength(2)
    expect(JSON.stringify(result)).not.toContain('hunter2')
  })
})
