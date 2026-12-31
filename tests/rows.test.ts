import { describe, expect, it } from 'vitest'
import { openStore } from '../server/db.ts'
import { reportAll } from '../shared/report.ts'
import { MAX_ROWS, checkRows, readRows, redactRun, runRows, unusedColumns } from '../shared/rows.ts'
import type { ResponseData, Sender } from '../shared/types.ts'
import { emptyRequest, requestNode, startDoc } from '../shared/util.ts'

const csv = (text: string) => readRows('data.csv', text)

describe('reading a data file', () => {
  it('reads CSV as spreadsheets write it', () => {
    expect(csv('\uFEFFemail, role\r\nann@example.com,admin\r\n\r\n"b, ""bob""\nx",\r\n')).toEqual([{ email: 'ann@example.com', role: 'admin' }, { email: 'b, "bob"\nx', role: '' }])
    expect(csv('a;"b,c";d\n1;2,5;3')).toEqual([{ a: '1', 'b,c': '2,5', d: '3' }])
    expect(csv('a\tb\n007\tខ្មែរ')).toEqual([{ a: '007', b: 'ខ្មែរ' }])
    expect(csv('a\n""\nx')).toEqual([{ a: '' }, { a: 'x' }])
  })
  it('keeps the types of JSON', () => {
    expect(readRows('d.JSON', '[{"n":1,"ok":true,"list":[1],"none":null}]')).toEqual([{ n: 1, ok: true, list: [1], none: null }])
  })
  it.each([
    ['d.csv', '', 'no rows'], ['d.csv', 'a,b\n', 'no rows'], ['d.csv', 'a,b\n1,2\n1', 'Row 2 has 1 values, but there are 2 columns'],
    ['d.csv', 'a,\n1,2', 'Column 2 has no name'], ['d.csv', 'a,a\n1,2', 'Two columns are called "a"'], ['d.csv', 'a\n"x', 'never closed'],
    ['d.csv', 'a\n\uFFFD', 'UTF-8'], ['d.xlsx', 'a', '.csv or .json'], ['d.json', '{', 'not valid JSON'], ['d.json', '{"a":1}', 'list of objects'],
    ['d.json', '[1]', 'list of objects'], ['d.json', '[]', 'no rows'], ['d.json', '[{"id":12345678901234567890}]', 'The number in "id" is too long'],
  ])('refuses %s with %j', (name, text, message) => expect(() => readRows(name, text)).toThrow(message))
  it('limits the number of rows', () => expect(() => checkRows(Array.from({ length: MAX_ROWS + 1 }, () => ({})))).toThrow('Up to 500'))
})

const doc = startDoc()
doc.nodes.push({ id: 'a', type: 'request', position: { x: 200, y: 0 }, data: requestNode('Create', { ...emptyRequest(), url: '{{base}}/{{name}}?pin={{pin}}' }) })
doc.edges.push({ id: 'e', source: 'start', sourceHandle: 'out', target: 'a', targetHandle: 'in' })
doc.variables.push({ id: 'b', key: 'base', value: 'http://t', secret: false }, { id: 'p', key: 'pin', value: '0000', secret: true })

const sender = (seen: string[]): Sender => async (req): Promise<ResponseData> => {
  seen.push(req.url)
  return { status: req.url.includes('/bad') ? 500 : 200, statusText: '', headers: [], body: `echo ${req.url}`, size: 1 }
}

describe('running rows', () => {
  it('runs each row in order with its own values, and goes on after a failure', async () => {
    const seen: string[] = []
    const events: string[] = []
    const r = await runRows({ doc, send: sender(seen), rows: [{ name: 'bad', pin: 98765 }, { name: 'bob' }], vars: { name: 'unused' }, emit: (e) => events.push(e.type) })
    expect(seen).toEqual(['http://t/bad?pin=98765', 'http://t/bob?pin=0000'])
    expect(events).toEqual(['step', 'step', 'row', 'step', 'step', 'row'])
    expect(r).toMatchObject({ status: 'failed', steps: [], rows: [{ status: 'failed', values: { name: 'bad' } }, { status: 'passed', values: { name: 'bob' } }] })
  })
  it('stops all rows', async () => {
    const abort = new AbortController()
    const seen: string[] = []
    const r = await runRows({ doc, send: sender(seen), rows: [{ name: 'a' }, { name: 'b' }, { name: 'c' }], signal: abort.signal, emit: (e) => { if (e.type === 'row') abort.abort(new Error('Stopped')) } })
    expect(seen).toHaveLength(1)
    expect([r.status, r.rows!.map((x) => x.status)]).toEqual(['stopped', ['passed', 'stopped', 'stopped']])
  })
  it('hides secrets from the file in the history and in every report', async () => {
    const result = await runRows({ doc, send: sender([]), rows: [{ name: 'bad', pin: 98765, apiToken: 'abc' }, { name: 'bob', pin: 'hunter22' }] })
    const safe = redactRun(result, doc.variables)
    for (const text of [JSON.stringify(safe), ...(['json', 'junit', 'html'] as const).map((f) => reportAll(f, [{ flow: 'F', result: safe }]))]) expect(text).not.toMatch(/98765|hunter22|"abc"|: abc/)
    const s = openStore(':memory:')
    const id = s.saveRun(s.create({ id: 'f', name: 'F', doc }), safe, 'app')
    expect(s.runs('f')).toMatchObject([{ status: 'failed', rows: 2 }])
    expect(s.run(id)!.result.rows).toHaveLength(2)
    expect(s.responses('f').a.steps).toMatchObject([{ request: { url: 'http://t/bob?pin=••••••' } }])
  })
  it('reports each row on its own', async () => {
    const result = await runRows({ doc, send: sender([]), rows: [{ name: 'bad' }, { name: 'bob' }] })
    const xml = reportAll('junit', [{ flow: 'F', result }])
    expect(xml.match(/<testsuite name="[^"]*"/g)).toEqual(['<testsuite name="F [row 1]"', '<testsuite name="F [row 2]"'])
    expect(xml.match(/<failure/g)).toHaveLength(1)
    expect(reportAll('html', [{ flow: 'F', result }])).toContain('<h1>F: 1 of 2 rows passed</h1>')
  })
  it('names the columns that nothing uses', () => {
    const nested = { ...doc, variables: [{ id: 'b', key: 'base', value: 'http://{{host}}', secret: false }] }
    expect(unusedColumns([{ name: 1, host: 1 }, { nmae: 1 }], [nested])).toEqual(['nmae'])
  })
})
