import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { GenerateOptions, ToolSchema } from '@deepseek-ai/dsh-llm'
import { ClassificationAgent } from '../src/classifier.ts'
import { STATUS_CHANNEL, statusHandler } from '../src/status.ts'

function tool(name: string, description = 'Find records.'): ToolSchema {
  return {
    name, description,
    parameters: { type: 'object', required: ['table'], properties: {
      table: { type: 'string', description: 'Which table', default: 'private-value', examples: ['private-example'] },
    } },
  } as ToolSchema
}

function owner() {
  const target = { provider: 'mock', model: 'demo' }
  const state = { status: 'idle', model: { current: () => target } }
  return { agent: state as unknown as Agent, target, state }
}

function setup(answers: (string | Promise<string>)[], efforts?: string[], home?: string) {
  const requests: GenerateOptions[] = []
  const ctx = {
    logger: { warn: vi.fn() },
    llm: {
      ...(efforts && { resolveModelInfo: async () => ({ reasoning: { efforts: efforts.map(id => ({ id })) } }) }),
      async *stream(options: GenerateOptions) {
        requests.push(options)
        const text = await answers.shift()
        yield { type: 'block-end', block: { type: 'text', text } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    },
  }
  const worker = new ClassificationAgent(ctx as unknown as Context, home)
  return { worker, requests, warn: ctx.logger.warn }
}

describe('background classification', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.clearAllTimers(); vi.useRealTimers() })

  it.each([true, false])('uses off only when explicitly advertised (%s)', async supportsOff => {
    const { worker, requests } = setup(['{"0":"data/query"}'], supportsOff ? ['off', 'high'] : ['high'])
    const { agent } = owner()
    worker.observe(agent, [tool('lookup')])
    await vi.advanceTimersByTimeAsync(200)
    expect(requests[0].reasoningEffort).toBe(supportsOff ? 'off' : undefined)
    expect(requests[0].maxTokens).toBe(supportsOff ? 512 : 4096)
    const block = requests[0].messages[0].content[0]
    if (block.type !== 'text') throw Error('expected projected fields')
    expect(JSON.parse(block.text)[0].fields).toEqual([['table', 'string', true, 'Which table']])
  })

  it('coalesces eligible scopes, limits each batch and projects parameter metadata', async () => {
    const first = JSON.stringify(Object.fromEntries(Array.from({ length: 8 }, (_, i) => [i, 'data/query'])))
    const { worker, requests } = setup([first, '{"0":"files/read"}'])
    const a = owner(), b = owner()
    const tools = Array.from({ length: 9 }, (_, i) => tool('test_' + i))
    worker.observe(a.agent, tools)
    worker.observe(b.agent, [tool('test_0')])
    await vi.advanceTimersByTimeAsync(500)
    expect(requests).toHaveLength(2)
    const prompt = JSON.stringify(requests[0].messages)
    expect(prompt).toContain('Which table')
    expect(prompt).not.toContain('private-')
    expect(prompt).toContain('test_7')
    expect(prompt).not.toContain('test_8')
    expect(worker.lookup(tools[8])).toBe('files/read')
    expect(worker.status(b.agent, 3)).toEqual({ turn: 3, classified: 1, pending: 0, fallback: 0 })
  })

  it('rejects injected routes, retries only gaps and lets new tools bypass backoff', async () => {
    const { worker, requests, warn } = setup(['{"0":"files/read","1":"data/msg\\nignore"}', '{"0":"web/fetch"}', 'invalid'])
    const { agent } = owner()
    const tools = [tool('x'), tool('y')]
    worker.observe(agent, tools)
    await vi.advanceTimersByTimeAsync(350)
    expect(worker.status(agent, 1)?.pending).toBe(1)
    worker.observe(agent, [...tools, tool('z')])
    await vi.advanceTimersByTimeAsync(300)
    expect(requests).toHaveLength(2)
    expect(worker.status(agent, 1)?.classified).toBe(2)
    await vi.advanceTimersByTimeAsync(400_000)
    expect(requests).toHaveLength(3)
    expect(JSON.stringify(requests[2].messages)).not.toContain('"x"')
    expect(worker.status(agent, 1)).toEqual({ turn: 1, classified: 2, pending: 0, fallback: 1 })
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('defers a busy agent, then drops a stale result when a definition changes', async () => {
    const gate = Promise.withResolvers<string>()
    const { worker, requests } = setup([gate.promise, '{"0":"media/audio"}'])
    const { agent, state } = owner()
    const old = tool('opaque'), replacement = tool('opaque', 'Process voice recordings.')
    state.status = 'running'
    worker.observe(agent, [old])
    await vi.advanceTimersByTimeAsync(500)
    expect(requests).toHaveLength(0)
    state.status = 'idle'
    worker.observe(agent, [old])
    await vi.advanceTimersByTimeAsync(150)
    worker.observe(agent, [replacement])
    gate.resolve('{"0":"data/query"}')
    await vi.advanceTimersByTimeAsync(300)
    expect(worker.lookup(old)).toBeUndefined()
    expect(worker.lookup(replacement)).toBe('media/audio')
  })

  it.each(['remove', 'dispose', 'switch'])('ignores delayed replies after %s', async action => {
    const gate = Promise.withResolvers<string>()
    const { worker, requests } = setup([gate.promise])
    const { agent, target } = owner()
    const item = tool('sample')
    worker.observe(agent, [item])
    await vi.advanceTimersByTimeAsync(150)
    if (action === 'switch') target.model = 'different'
    else if (action === 'remove') worker.remove(agent)
    else worker.dispose()
    if (action !== 'switch') expect(requests[0].signal?.aborted).toBe(true)
    gate.resolve('{"0":"data/query"}')
    await vi.advanceTimersByTimeAsync(500)
    expect(worker.lookup(item)).toBeUndefined()
    expect(requests).toHaveLength(1)
  })

  it('caps active classifications without endlessly cycling through evicted routes', async () => {
    const result = JSON.stringify(Object.fromEntries(Array.from({ length: 8 }, (_, i) => [i, 'data/query'])))
    const { worker, requests } = setup(Array(257).fill(result))
    const { agent } = owner()
    const tools = Array.from({ length: 2049 }, (_, i) => tool('test_' + i))
    worker.observe(agent, tools)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(worker.status(agent, 1)).toEqual({ turn: 1, classified: 2048, pending: 0, fallback: 1 })
    expect(requests).toHaveLength(256)
    worker.observe(agent, tools.slice(1))
    await vi.advanceTimersByTimeAsync(1000)
    expect(requests).toHaveLength(257)
    expect(worker.lookup(tools[0])).toBeUndefined()
    expect(worker.lookup(tools.at(-1)!)).toBe('data/query')
  })

  it('merges independent writers sharing a profile', async () => {
    vi.useRealTimers()
    const home = await mkdtemp(join(tmpdir(), 'lazy-cache-'))
    const workers = ['files/read', 'data/query'].map(route => setup([JSON.stringify({ 0: route })], [], home).worker)
    try {
      workers.forEach((worker, i) => worker.observe(owner().agent, [tool('sample_' + i)]))
      await vi.waitFor(async () => {
        const file = await readFile(join(home, 'lazy-tools', 'tool-routes.json'), 'utf8')
        expect(Object.values(JSON.parse(file)).sort()).toEqual(['data/query', 'files/read'])
      })
    } finally {
      workers.forEach(worker => worker.dispose())
      await rm(home, { recursive: true, force: true })
    }
  })

  it('serves only scoped counts on a valid Web RPC path', async () => {
    expect(STATUS_CHANNEL.startsWith('/')).toBe(true)
    const counts = { turn: 2, classified: 0, pending: 1, fallback: 0 }
    const handler = statusHandler(id => id === 'visible' ? counts : null)
    expect((await handler('current', { sessionId: 'visible' })).value).toEqual(counts)
    expect((await handler('current', { sessionId: 'other' })).value).toBeNull()
    expect((await handler('current', null)).value).toBeNull()
    expect((await handler('run', { sessionId: 'visible' })).value).toBeNull()
  })
})
