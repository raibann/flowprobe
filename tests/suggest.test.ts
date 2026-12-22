import { describe, expect, it } from 'vitest'
import { openVariable, suggestVariables } from '../shared/template.ts'
import type { FlowNode } from '../shared/types.ts'
import { emptyRequest, requestNode } from '../shared/util.ts'

describe('variable suggestions', () => {
  it('finds the variable at the caret', () => {
    const at = (text: string) => openVariable(text.replace('|', ''), text.indexOf('|'))
    expect(at('a{|')).toEqual({ start: 1, end: 2, query: '', single: true })
    expect(at('{{apiKe|')).toEqual({ start: 0, end: 7, query: 'apiKe', single: false })
    expect(at('{{api|Key}}/x')).toEqual({ start: 0, end: 10, query: 'api', single: false })
    expect(at('{{ho|/path/{{id}}')).toMatchObject({ start: 0, end: 4 })
    expect(at('{"a": {{|}')).toMatchObject({ start: 6, end: 8 })
    for (const none of ['{{a}}|', 'abc|', '{"a|', '{\n|']) expect(at(none)).toBeNull()
  })
  it('lists set, saved, used and built-in variables, best match first', () => {
    const data = requestNode('Login', { ...emptyRequest(), url: '{{baseUrl}}/{{apiKey}}' })
    data.saves = [{ ...({ id: 's', source: 'body', path: 'token' } as const), variable: 'token' }]
    const nodes = [{ id: 'a', type: 'request', position: { x: 0, y: 0 }, data }] as FlowNode[]
    const doc = { nodes, variables: [{ id: '1', key: 'baseUrl', value: 'http://x', secret: false }, { id: '2', key: 'myKey', value: 'hidden', secret: true }] }
    expect(suggestVariables(doc, '').map((s) => s.name)).toEqual(['baseUrl', 'myKey', 'token', 'apiKey', '$guid', '$timestamp', '$isoTimestamp', '$randomInt'])
    expect(suggestVariables(doc, 'KEY')).toEqual([{ name: 'myKey', value: '••••••' }, { name: 'apiKey' }])
    expect(suggestVariables(doc, 't')[0]).toEqual({ name: 'token', from: 'Login' })
    expect(suggestVariables(doc, 'api', 'apiKey')).toEqual([])
  })
})
