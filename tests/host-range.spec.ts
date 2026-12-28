import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

it('keeps DSH runtime peers on the same 0.4 line as the host', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const range = manifest.engines.dsh
  expect(range).toBe('>=0.4.0-rc.1 <0.5.0-0')
  for (const name of ['agent', 'llm', 'scope', 'session', 'system-prompt', 'tools']) {
    expect(manifest.peerDependencies[`@deepseek-ai/dsh-${name}`]).toBe(range)
  }
})
