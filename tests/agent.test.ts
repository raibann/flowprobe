import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { agentPrompt } from '../shared/agent.ts'

const guide = readFileSync(new URL('../docs/flow-file.md', import.meta.url), 'utf8')

test('the agent prompt works outside this project', () => {
  const prompt = agentPrompt({ guide, origin: 'http://localhost:4466', goal: ' Pay an order ' })
  expect(prompt).toContain('Test this scenario:\n\nPay an order\n')
  expect(prompt).toContain('http://localhost:4466/api/flow-validate')
  for (const part of ['"flowprobe": 1', '## Blocks', '## Checks and saved values', '## Variables']) expect(prompt).toContain(part)
  // Files and commands that only exist here.
  expect(prompt).not.toMatch(/shared\/types|cli\.ts/)
  expect(agentPrompt({ guide, origin: '', goal: ' ' })).toContain('Test the main path through this API')
})
