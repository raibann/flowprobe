export type Token = { type: 'key' | 'string' | 'number' | 'word' | 'mark' | 'variable' | 'space' | 'other'; text: string }

const PARTS = /(\{\{[^{}\n]+\}\})|("(?:\\.|[^"\\\n])*"?)|(-?\d[\d.eE+-]*)|((?:true|false|null)\b)|([{}[\],:])|(\s+)|[^\s{}[\],:"]+/g

/** Splits JSON, which may contain {{variables}}, into parts. Joined together they are always the original text. */
export function tokens(text: string): Token[] {
  const out: Token[] = []
  for (const m of text.matchAll(PARTS)) {
    const type = m[1] ? 'variable' : m[2] ? 'string' : m[3] ? 'number' : m[4] ? 'word' : m[5] ? 'mark' : m[6] ? 'space' : 'other'
    if (m[5] === ':') {
      const before = out.findLast((x) => x.type !== 'space')
      if (before?.type === 'string') before.type = 'key'
    }
    out.push({ type, text: m[0] })
  }
  return out
}

/** The line of the first mistake, or 0 when the text is valid JSON once its variables are filled in. */
export function badLine(text: string): number {
  try {
    JSON.parse(tokens(text).map((x) => (x.type === 'variable' ? '""' : x.text)).join(''))
    return 0
  } catch (e) {
    return Number(/line (\d+)/.exec(String(e))?.[1]) || text.trimEnd().split('\n').length
  }
}

/** Indents valid JSON without parsing its values, so variables and long numbers stay exactly as written. */
export function formatJson(text: string): string {
  const parts = tokens(text).filter((x) => x.type !== 'space')
  let out = ''
  let depth = 0
  const line = () => `\n${'  '.repeat(depth)}`
  parts.forEach(({ type, text: part }, i) => {
    const mark = type === 'mark' ? part : ''
    const empty = i > 0 && parts[i - 1].type === 'mark' && '{['.includes(parts[i - 1].text)
    if (mark === '}' || mark === ']') {
      depth--
      out += empty ? mark : line() + mark
    } else {
      if (empty) out += line()
      out += mark === ':' ? ': ' : part
      if (mark === '{' || mark === '[') depth++
      if (mark === ',') out += line()
    }
  })
  return out
}
