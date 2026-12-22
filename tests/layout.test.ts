import { expect, test } from 'vitest'
import { arrange } from '../shared/layout.ts'
import type { FlowEdge, FlowNode } from '../shared/types.ts'
import { emptyRequest, requestNode } from '../shared/util.ts'

const block = (id: string, x = 0, y = 0): FlowNode => (id === 'start'
  ? { id, type: 'start', position: { x, y }, data: { kind: 'start' } }
  : { id, type: 'request', position: { x, y }, data: requestNode(id, emptyRequest()) })
const line = (text: string): FlowEdge => {
  const [source, sourceHandle, target] = text.split(' ')
  return { id: text, source, sourceHandle, target, targetHandle: 'in' }
}
const HEIGHT = 130
const tidy = (nodes: FlowNode[], edges: FlowEdge[]) => {
  const at = arrange({ nodes, edges }, () => HEIGHT)
  return nodes.map((n) => ({ ...n, position: at.get(n.id)! }))
}
/** What the engine runs after each port, in order. */
const runs = (nodes: FlowNode[], edges: FlowEdge[]) => nodes.flatMap((n) => ['out', 'success', 'fail'].map((port) =>
  edges.filter((e) => e.source === n.id && e.sourceHandle === port).map((e) => nodes.find((x) => x.id === e.target)!)
    .sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x).map((x) => x.id)))
const overlaps = (nodes: FlowNode[]) => nodes.some((a, i) => nodes.slice(i + 1).some((b) => Math.abs(a.position.x - b.position.x) < 200 && Math.abs(a.position.y - b.position.y) < HEIGHT))

test('puts a chain in one row and other branches below it, and loose blocks last', () => {
  const nodes = [block('start', 40, 100), block('a', 700, 900), block('b', 10, 20), block('no', 5, 5), block('c', 300, 950), block('loose', 0, -500)]
  const edges = ['start out a', 'a success b', 'a fail no', 'start out c'].map(line)
  const at = Object.fromEntries(tidy(nodes, edges).map((n) => [n.id, n.position]))
  expect(at).toEqual({ start: { x: 40, y: 100 }, a: { x: 240, y: 100 }, b: { x: 530, y: 100 }, no: { x: 530, y: 280 }, c: { x: 240, y: 460 }, loose: { x: 240, y: 640 } })
})

test('a circular connection does not hang or overlap', () => {
  const nodes = ['start', 'a', 'b', 'x', 'y'].map((id) => block(id))
  expect(overlaps(tidy(nodes, ['start out a', 'a success b', 'b success a', 'x success y', 'y success x'].map(line)))).toBe(false)
})

test('never changes the running order, overlaps blocks or draws a line backwards', () => {
  let seed = 7
  const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n
  for (let round = 0; round < 400; round++) {
    const count = 2 + random(12)
    const nodes = [block('start'), ...Array.from({ length: count }, (_, i) => block(`n${i}`, random(900), random(900)))]
    const edges: FlowEdge[] = []
    for (let i = 0; i < count; i++) {
      if (!random(3)) edges.push(line(`start out n${i}`))
      for (let j = i + 1; j < count; j++) if (!random(4)) edges.push(line(`n${i} ${random(2) ? 'success' : 'fail'} n${j}`))
    }
    const after = tidy(nodes, edges)
    expect(after.every((n) => n.position)).toBe(true)
    expect(runs(after, edges)).toEqual(runs(nodes, edges))
    expect(overlaps(after)).toBe(false)
    const x = new Map(after.map((n) => [n.id, n.position.x]))
    expect(edges.every((e) => x.get(e.target)! > x.get(e.source)!)).toBe(true)
    // Tidying again moves nothing.
    expect(tidy(after, edges)).toEqual(after)
  }
})
