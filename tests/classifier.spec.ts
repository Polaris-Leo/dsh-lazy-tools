import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { GenerateOptions, ToolSchema } from '@deepseek-ai/dsh-llm'
import { ClassificationAgent } from '../src/classifier.ts'
import { statusHandler, type Batch } from '../src/status.ts'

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

type Answer = string | { text: string; finish: string }
function setup(answers: (Answer | Promise<Answer>)[], efforts?: string[], home?: string) {
  const requests: GenerateOptions[] = []
  const ctx = {
    logger: { warn: vi.fn() },
    llm: {
      ...(efforts && { resolveModelInfo: async () => ({ reasoning: { efforts: efforts.map(id => ({ id })) } }) }),
      async *stream(options: GenerateOptions) {
        requests.push(options)
        const answer = await answers.shift()
        const { text, finish } = typeof answer === 'object' ? answer : { text: answer ?? '', finish: 'stop' }
        yield { type: 'block-end', block: { type: 'text', text } }
        yield { type: 'finish', reason: { kind: finish } }
      },
    },
  }
  const batches: Batch[] = []
  const worker = new ClassificationAgent(ctx as unknown as Context, home, batches)
  return { worker, requests, batches, warn: ctx.logger.warn }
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

  it('uses a supported low reasoning effort with room for reasoning tokens', async () => {
    const { worker, requests } = setup(['{"0":"files/read"}'], ['low', 'medium', 'high'])
    worker.observe(owner().agent, [tool('docs')])
    await vi.advanceTimersByTimeAsync(200)
    expect(requests[0]).toMatchObject({ reasoningEffort: 'low', maxTokens: 4096 })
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
    expect(worker.summary().progress).toMatchObject({ done: 9, pending: 0, failed: 0 })
  })

  it.each([
    '结果如下：\n```JSON\n{"0":" Files / Read ","1":"data/Query Records"}\n```',
    '<think>{"0":"web/guess"}</think>\n{"routes":{"1":"data/query_records","0":"files/read"}}',
    '{"results":[{"id":"1","group":"data","topic":"query_records"},{"id":0,"route":"files/read"}]}',
    '[{"id":1,"route":"data/query_records"},{"id":0,"route":"files/read"}]',
    '[结果] {"0":{"id":0,"route":"files/read"},"1":{"id":"1","route":"data/query_records"}} [完成]',
    '{note} [ {"id":1,"route":"data/query_records"},{"id":0,"route":"files/read"} ] [end]',
    '{"0":{"id":0,"route":"files/read"},"1":{"id":1,"route":"data/query_records"}}',
    '[1] {"0":"files/read","1":"data/query_records"} [2]',
  ])('accepts unambiguous model variants without extra requests (%#)', async answer => {
    const { worker, requests, batches } = setup([answer])
    const items = [tool('read_docs'), tool('records')]
    worker.observe(owner().agent, items)
    await vi.advanceTimersByTimeAsync(3000)
    expect(items.map(t => worker.lookup(t))).toEqual(['files/read', 'data/query_records'])
    expect(requests).toHaveLength(1)
    expect(batches[0].error).toBeUndefined()
    expect(requests[0].system).toContain('"0", "1"')
  })

  it.each([
    '{"1":"files/read","2":"data/query"}',
    '{"0":"files/read","0":"web/search"}',
    '{"0":{"id":1,"route":"files/read"}}',
    '{"0":{"id":[0],"route":"files/read"}}',
    '[{"id":0,"route":"files/read"},{"id":0,"route":"web/search"}]',
    '["files/read"]',
    'Example {"0":"files/read"} Answer {"1":"data/query"}',
    'Example {"0":"files/read"} Answer {"1":',
    '{"0":"files/read","1":"data/query_records" ]',
    '<think>{"0":"files/read"}',
    '{"0":"unknown/topic","1":"data/fetch; execute"}',
  ])('never guesses ambiguous mappings or accepts unsafe paths (%#)', async answer => {
    const { worker, requests, batches } = setup([answer])
    const tools = [tool('a'), tool('b')]
    worker.observe(owner().agent, tools)
    await vi.advanceTimersByTimeAsync(200)
    expect(requests).toHaveLength(1)
    expect(batches).toEqual([expect.objectContaining({
      size: 2, succeeded: 0, duration: expect.any(Number), error: expect.stringMatching(/^(invalid|invalidRoute)$/),
    })])
    expect(tools.map(t => worker.lookup(t))).toEqual([undefined, undefined])
    expect(worker.summary().progress.done).toBe(0)
  })

  it('distinguishes a deadline from cancellation even when the stream returns an aborted finish', async () => {
    const deadline = new AbortController()
    const clock = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal)
    try {
      const gate = Promise.withResolvers<Answer>()
      const { worker, batches, requests } = setup([gate.promise])
      worker.observe(owner().agent, [tool('a')])
      await vi.advanceTimersByTimeAsync(150)
      expect(clock).toHaveBeenCalledWith(45_000)
      deadline.abort()
      expect(requests[0].signal?.aborted).toBe(true)
      gate.resolve({ text: '', finish: 'aborted' })
      await vi.advanceTimersByTimeAsync(100)
      expect(batches[0]).toMatchObject({ error: 'timeout', succeeded: 0 })
    } finally {
      clock.mockRestore()
    }
  })

  it.each([
    ['error', 'provider'], ['aborted', 'cancelled'], ['max-tokens', 'truncated'],
  ])('discards unfinished results and distinguishes %s', async (finish, error) => {
    const { worker, batches } = setup([{ text: '{"0":"files/read"}', finish }])
    worker.observe(owner().agent, [tool('a')])
    await vi.advanceTimersByTimeAsync(200)
    expect(batches[0]).toMatchObject({ error, succeeded: 0 })
  })

  it.each([
    ['', 'empty'], ['x'.repeat(4097), 'truncated'], ['not JSON', 'invalid'],
    ['{}', 'missing'], ['{"0":"bad/path"}', 'invalidRoute'],
  ])('identifies unusable outputs without exposing them (%#)', async (answer, error) => {
    const { worker, batches } = setup([answer])
    worker.observe(owner().agent, [tool('a')])
    await vi.advanceTimersByTimeAsync(200)
    expect(batches[0]).toMatchObject({ error, succeeded: 0 })
  })

  it('retries only missing ids with fresh instructions and no previous answer', async () => {
    const { worker, requests, batches } = setup(['Final answer: {"1":"data/query"}', '{"0":"files/read"}'])
    const tools = [tool('docs'), tool('records')]
    worker.observe(owner().agent, tools)
    await vi.advanceTimersByTimeAsync(5000)
    expect(batches[1]).toMatchObject({ error: 'missing', succeeded: 1 })
    expect(requests).toHaveLength(2)
    expect(requests[1].system).toContain('Retry')
    expect(JSON.stringify(requests[1])).not.toContain('Final answer')
    expect(JSON.stringify(requests[1].messages)).not.toContain('records"')
    expect(tools.map(t => worker.lookup(t))).toEqual(['files/read', 'data/query'])
  })

  it.each(['error', 'max-tokens', 'stop'])('recovers a failed batch of eight after %s in one retry', async finish => {
    const tools = Array.from({ length: 8 }, (_, i) => tool('test_' + i))
    const routes = Object.fromEntries(tools.map((_, i) => [i, 'data/topic' + i]))
    const { worker, requests, batches } = setup([
      { text: finish === 'stop' ? 'unusable' : JSON.stringify(routes), finish },
      'Here are the results: ' + JSON.stringify(routes),
    ])
    worker.observe(owner().agent, tools)
    await vi.advanceTimersByTimeAsync(5000)
    expect(batches.map(b => b.succeeded)).toEqual([8, 0])
    expect(requests).toHaveLength(2)
    expect(requests[1].system).toContain('Retry')
    expect(tools.map(t => worker.lookup(t))).toEqual(Object.values(routes))
  })

  it('rejects injected routes, retries only gaps and lets new tools bypass backoff', async () => {
    const { worker, requests, warn } = setup(['{"0":"files/read","1":"data/msg\\nignore"}', '{"0":"web/fetch"}', 'invalid'])
    const { agent } = owner()
    const tools = [tool('x'), tool('y')]
    worker.observe(agent, tools)
    await vi.advanceTimersByTimeAsync(350)
    expect(worker.summary().progress.pending).toBe(1)
    worker.observe(agent, [...tools, tool('z')])
    await vi.advanceTimersByTimeAsync(300)
    expect(requests).toHaveLength(2)
    expect(worker.summary().progress.done).toBe(2)
    await vi.advanceTimersByTimeAsync(400_000)
    expect(requests).toHaveLength(3)
    expect(JSON.stringify(requests[2].messages)).not.toContain('"x"')
    expect(worker.summary().progress).toMatchObject({ done: 2, pending: 0, failed: 1 })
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
    const { worker, requests, batches } = setup([gate.promise])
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
    expect(batches[0].error).toBe('cancelled')
  })

  it('caps active classifications without endlessly cycling through evicted routes', async () => {
    const result = JSON.stringify(Object.fromEntries(Array.from({ length: 8 }, (_, i) => [i, 'data/query'])))
    const { worker, requests } = setup([...Array(256).fill(result), '{"0":"data/query"}'])
    const { agent } = owner()
    const tools = Array.from({ length: 2049 }, (_, i) => tool('test_' + i))
    worker.observe(agent, tools)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(worker.summary().progress).toMatchObject({ done: 2048, pending: 0, capacity: 1 })
    expect(requests).toHaveLength(256)
    worker.observe(agent, tools.slice(1))
    await vi.advanceTimersByTimeAsync(1000)
    expect(requests).toHaveLength(257)
    expect(worker.lookup(tools[0])).toBeUndefined()
    expect(worker.lookup(tools.at(-1)!)).toBe('data/query')
  })

  it('rejects obsolete confirmations before refresh and after a model change', async () => {
    const { worker, requests } = setup(['{"0":"data/query"}'])
    const { agent, target } = owner()
    const tools = [tool('lookup')]
    worker.observe(agent, tools)
    await vi.advanceTimersByTimeAsync(200)
    const snapshot = () => ({ ...worker.summary(), enabled: true, live: true, batches: [], tools: [] })
    const refresh = vi.fn(() => worker.observe(agent, tools))
    const run = vi.fn((op: 'retry' | 'reclassify') => worker.request(op))
    const rpc = statusHandler(snapshot, refresh, run)
    const revision = snapshot().revision
    expect((await rpc('snapshot', {})).ok).toBe(true)
    expect((await rpc('reclassify', { revision: 'old' })).ok).toBe(false)
    expect(refresh).not.toHaveBeenCalled()
    target.model = 'other'
    expect(await rpc('reclassify', { revision })).toEqual({ ok: false, error: 'stale' })
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(run).not.toHaveBeenCalled()
    expect(requests).toHaveLength(1)
    worker.dispose()
  })

  it('caps history and rejects a replayed confirmation even after work finishes', async () => {
    const { worker, requests, batches } = setup(Array(32).fill('{"0":"data/query"}'))
    worker.observe(owner().agent, [tool('lookup', 'sensitive metadata')])
    await vi.advanceTimersByTimeAsync(200)
    const snapshot = () => ({ ...worker.summary(), enabled: true, live: true, batches, tools: [] })
    const rpc = statusHandler(snapshot, () => {}, op => worker.request(op))
    for (let i = 0; i < 31; i++) {
      const payload = { revision: snapshot().revision }
      expect((await rpc('reclassify', payload)).ok).toBe(true)
      await vi.advanceTimersByTimeAsync(200)
      expect(await rpc('reclassify', payload)).toEqual({ ok: false, error: 'stale' })
    }
    expect(requests).toHaveLength(32)
    expect(batches).toHaveLength(30)
    expect(batches.every(batch => batch.reason === 'reclassify')).toBe(true)
    expect(JSON.stringify(batches)).not.toContain('sensitive')
  })

  it.each([true, false])('retires a failed manual request even after cooldown (cached: %s)', async cached => {
    const initial = cached ? ['{"0":"files/read"}'] : ['{}', '{}']
    const { worker, requests } = setup([...initial, '{}', '{}', '{"0":"data/query"}'])
    const { agent } = owner()
    const item = tool('lookup')
    worker.observe(agent, [item])
    await vi.advanceTimersByTimeAsync(3000)
    expect(worker.request(cached ? 'reclassify' : 'retry')).toBe(true)
    await vi.advanceTimersByTimeAsync(310_000)
    worker.observe(agent, [item])
    await vi.advanceTimersByTimeAsync(500)
    expect(requests).toHaveLength(initial.length + 2)
    expect(worker.lookup(item)).toBe(cached ? 'files/read' : undefined)
    expect(worker.summary()).toMatchObject({ busy: false, progress: { failed: 1, pending: 0 } })
    expect(worker.request('retry')).toBe(true)
    await vi.advanceTimersByTimeAsync(300)
    expect(worker.lookup(item)).toBe('data/query')
    expect(worker.summary().progress.done).toBe(1)
    worker.dispose()
  })

  it('confirms only models receiving failed definitions', async () => {
    const { worker, requests } = setup(['{"0":"files/read"}', '{}', '{}', '{"0":"web/fetch"}'])
    const a = owner(), b = owner()
    b.target.model = 'second'
    worker.observe(a.agent, [tool('demo')])
    worker.observe(b.agent, [tool('demo')])
    await vi.advanceTimersByTimeAsync(3000)
    expect(worker.summary()).toMatchObject({
      models: ['mock/demo', 'mock/second'], retryModels: ['mock/second'], busy: false,
    })
    expect(worker.request('retry')).toBe(true)
    await vi.advanceTimersByTimeAsync(200)
    expect(requests).toHaveLength(4)
    expect(requests[3]).toMatchObject({ provider: 'mock', model: 'second' })
    expect(worker.summary().retryModels).toEqual([])
  })

  it('marks volatile routes and retries storage without reclassifying the same tool', async () => {
    vi.useRealTimers()
    const home = await mkdtemp(join(tmpdir(), 'lazy-storage-'))
    const path = join(home, 'lazy-tools')
    await writeFile(path, 'not a directory')
    const { worker, requests, batches } = setup(['{"0":"files/read"}', '{"0":"web/fetch"}'], [], home)
    const { agent } = owner()
    const first = tool('one')
    try {
      worker.observe(agent, [first])
      await vi.waitFor(() => expect(batches[0]?.error).toBe('storage'))
      expect(worker.summary().unsaved).toBe(1)
      expect(worker.lookup(first)).toBe('files/read')
      await rm(path)
      worker.observe(agent, [first, tool('two')])
      await vi.waitFor(() => expect(worker.summary().unsaved).toBe(0))
      expect(requests).toHaveLength(2)
      expect(JSON.stringify(requests[1].messages)).not.toContain('"one"')
      expect(Object.values(JSON.parse(await readFile(join(path, 'tool-routes.json'), 'utf8'))).sort())
        .toEqual(['files/read', 'web/fetch'])
    } finally {
      worker.dispose()
      await rm(home, { recursive: true, force: true })
    }
  })

  it('syncs two live caches when a sibling replaces the same route', async () => {
    vi.useRealTimers()
    const home = await mkdtemp(join(tmpdir(), 'lazy-shared-'))
    const first = setup(['{"0":"data/query"}'], [], home).worker
    const second = setup(['{"0":"files/read"}'], [], home).worker
    const item = tool('same')
    try {
      first.observe(owner().agent, [item])
      await vi.waitFor(() => expect(first.summary().progress.done).toBe(1))
      second.observe(owner().agent, [item])
      await vi.waitFor(() => expect(second.summary().progress.done).toBe(1))
      await vi.waitFor(() => expect(first.lookup(item)).toBe('files/read'), { timeout: 4000 })
    } finally {
      first.dispose()
      second.dispose()
      await rm(home, { recursive: true, force: true })
    }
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

  it('deduplicates work, keeps previous routes during reclassification and only retries gaps', async () => {
    const gate = Promise.withResolvers<string>()
    const { worker, batches, requests } = setup([
      '{"0":"data/query","1":"files/read"}', gate.promise, 'invalid', '{"0":"media/audio"}',
    ])
    const a = owner(), b = owner()
    const tools = [tool('records'), tool('photo')]
    worker.observe(a.agent, tools)
    worker.observe(b.agent, [tool('photo')])
    await vi.advanceTimersByTimeAsync(200)
    expect(worker.summary().progress.done).toBe(2)
    expect(worker.request('retry')).toBe(false)
    expect(worker.request('reclassify')).toBe(true)
    expect(worker.request('reclassify')).toBe(false)
    await vi.advanceTimersByTimeAsync(150)
    expect(worker.summary().progress.running).toBe(2)
    expect(worker.lookup(tools[1])).toBe('files/read')
    gate.resolve('{"0":"data/find"}')
    await vi.advanceTimersByTimeAsync(3000)
    expect(worker.summary()).toMatchObject({ busy: false, progress: { done: 1, failed: 1, pending: 0 } })
    expect(worker.lookup(tools[1])).toBe('files/read')
    expect(worker.request('retry')).toBe(true)
    await vi.advanceTimersByTimeAsync(300)
    expect(worker.lookup(tools[1])).toBe('media/audio')
    expect(requests).toHaveLength(4)
    expect(JSON.stringify(requests[3].messages)).not.toContain('"records"')
    expect(batches[0]).toMatchObject({ reason: 'retry', size: 1, succeeded: 1 })
    expect(batches[1].error).toBe('invalid')
    expect(JSON.stringify(batches)).not.toContain('photo')
    expect(worker.summary().progress.done).toBe(2)
  })
})
