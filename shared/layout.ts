import type { FlowDoc, FlowNode, NodeData } from './types.ts'

const PORTS: Record<NodeData['kind'], string[]> = { start: ['out'], request: ['success', 'fail'], condition: ['true', 'false'], loop: ['each', 'done'], delay: ['done'], flow: ['success', 'fail'] }
const COLUMN = 290
/** Start is narrower than the other blocks. */
const FIRST = 200
const GAP = 50
/** Blocks without any line are put in rows of this many. */
const PER_ROW = 5

type Point = { x: number; y: number }

/**
 * Places the blocks in columns from left to right, with every branch in its own row.
 * Branches run from top to bottom, so blocks that follow the same port keep their order.
 */
export function arrange({ nodes, edges }: Pick<FlowDoc, 'nodes' | 'edges'>, heightOf: (n: FlowNode) => number): Map<string, Point> {
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const inOrder = (list: FlowNode[]) => list.sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x)
  const lines = edges.filter((e) => byId.has(e.source) && byId.has(e.target))
  /** Blocks after each port, in the order the engine runs them. */
  const groups = new Map(nodes.map((n) => [n.id, PORTS[n.data.kind].map((port) => inOrder([...new Set(lines.filter((e) => e.source === n.id && (e.sourceHandle ?? 'out') === port).map((e) => byId.get(e.target)!))]))]))
  const parents = new Map(nodes.map((n) => [n.id, lines.filter((e) => e.target === n.id).map((e) => e.source)]))
  /** Blocks that run before this one after the same port, so they must stay above it. */
  const above = new Map<string, Set<string>>(nodes.map((n) => [n.id, new Set()]))
  for (const ports of groups.values()) for (const group of ports) group.forEach((n, i) => { for (const x of group.slice(0, i)) above.get(n.id)!.add(x.id) })

  // The longest way to a block decides its column, so lines always lead to the right.
  const columns = new Map<string, number>()
  const column = (id: string): number => {
    const known = columns.get(id)
    if (known !== undefined) return known
    const least = byId.get(id)!.data.kind === 'start' ? 0 : 1
    // Also ends a circular connection.
    columns.set(id, least)
    const result = Math.max(least, ...parents.get(id)!.map((p) => column(p) + 1))
    columns.set(id, result)
    return result
  }

  const start = nodes.find((n) => n.data.kind === 'start')
  const origin = start?.position ?? { x: 0, y: 0 }
  const at = (col: number, y: number): Point => ({ x: origin.x + (col ? FIRST + (col - 1) * COLUMN : 0), y })
  const placed = new Map<string, Point>()
  const ready = (n: FlowNode) => !placed.has(n.id) && [...above.get(n.id)!].every((id) => placed.has(id))

  /** Places a block and what follows it. The first branch continues in the same row. Returns where the next row can start. */
  const place = (n: FlowNode, col: number, y: number): number => {
    placed.set(n.id, at(col, y))
    let bottom = y + heightOf(n) + GAP
    let next = y
    for (const child of groups.get(n.id)!.flat()) {
      // One that must stay below a block without a place yet comes later, after that block.
      if (!ready(child)) continue
      bottom = Math.max(bottom, place(child, Math.max(col + 1, column(child.id)), next))
      next = bottom
    }
    return bottom
  }

  let y = origin.y
  if (start) y = place(start, 0, y)
  const connected = new Set(lines.flatMap((e) => [e.source, e.target]))
  const rest = inOrder(nodes.filter((n) => connected.has(n.id)))
  // First the blocks that nothing leads to, then any others that are left.
  for (;;) {
    const n = rest.find((x) => ready(x) && !parents.get(x.id)!.some((p) => !placed.has(p))) ?? rest.find(ready)
    if (!n) break
    y = place(n, column(n.id), y)
  }
  const loose = inOrder(nodes.filter((n) => !placed.has(n.id)))
  for (let i = 0; i < loose.length; i += PER_ROW) {
    const row = loose.slice(i, i + PER_ROW)
    row.forEach((n, col) => placed.set(n.id, at(col + 1, y)))
    y += Math.max(...row.map(heightOf)) + GAP
  }
  return placed
}
