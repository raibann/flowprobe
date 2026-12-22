import { describe, expect, it } from 'vitest'
import { badLine, formatJson, tokens } from '../shared/json.ts'

describe('JSON with variables', () => {
  it('formats without changing any value', () => {
    expect(formatJson('{"a":{{id}},"big":12345678901234567890,"n":1.0,"l":[1,{"b":"{{x}}, y"}],"e":{},"f":[ ]}')).toBe(
      '{\n  "a": {{id}},\n  "big": 12345678901234567890,\n  "n": 1.0,\n  "l": [\n    1,\n    {\n      "b": "{{x}}, y"\n    }\n  ],\n  "e": {},\n  "f": []\n}')
  })
  it('matches JSON.stringify and does not change formatted text', () => {
    const value = [{ a: 'q"\\ {[,:', b: [[], {}, [null, true, -1.5e3]] }, 'ខ្មែរ', 0]
    const text = JSON.stringify(value, null, 2)
    expect(formatJson(JSON.stringify(value))).toBe(text)
    expect(formatJson(text)).toBe(text)
  })
  it('tells keys from strings and never loses text', () => {
    const text = '{ "k" : "v", x: {{v}} "open\n}} \\ @'
    expect(tokens(text).map((x) => x.text).join('')).toBe(text)
    expect(tokens(text).filter((x) => x.type === 'key' || x.type === 'variable').map((x) => x.text)).toEqual(['"k"', '{{v}}'])
  })
  it('finds the line of a mistake', () => {
    expect(badLine('{"a": {{id}}, {{key}}: 1}')).toBe(0)
    expect(badLine('{\n  "a": 1,\n}')).toBe(3)
    expect(badLine('{\n  "a": 1')).toBe(2)
  })
})
