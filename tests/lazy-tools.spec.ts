import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Fiber } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { LlmAdapter, projectToolUpdates, ToolCallId, createToolResultMessage, createUserMessage, type GenerateOptions, type StreamChunk, type UserMessage } from '@deepseek-ai/dsh-llm'
import { bindScopeParent, createScope } from '@deepseek-ai/dsh-scope'
import { SessionId, type JsonValue } from '@deepseek-ai/dsh-session'
import { type ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import { AgentToolRegistry, NativeToolRegistry, ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import { defineContentToolFixture, executeTool } from './fixture-tools.ts'
import * as LazyTools from '../src/index.ts'
import { DEFER_EXECUTE_TOOL_NAME, TOOL_SEARCH_NAME, type Config } from '../src/index.ts'

const contexts: Context[] = []
const signal = new AbortController().signal

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

function fixture(name: string, description: string) {
  return defineContentToolFixture({
    name,
    description,
    parameters: {},
    async execute() { return [{ type: 'text', text: `ran:${name}` }] },
  })
}

async function harness(config: Config = {}): Promise<{ ctx: Context; plugin: Fiber }> {
  const ctx = new Context()
  contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(AgentLoop, {})
  const plugin = await ctx.plugin(LazyTools, config)
  return { ctx, plugin }
}

async function createAgent(ctx: Context, id: string): Promise<Agent> {
  return await ctx.agentLoop.create(SessionId(id), { provider: 'mock', model: 'mock' })
}

async function execute(
  ctx: Context,
  agent: Agent,
  name: string,
  args: JsonValue,
): Promise<ToolExecutionResult> {
  return await executeTool(ctx, agent, name, args, signal)
}

/** Tool names the model would actually be offered on the next request. */
async function offered(ctx: Context, agent: Agent): Promise<string[]> {
  const assembly = await ctx.systemPrompt.assemble({ scope: agent })
  return assembly.tools.map(schema => schema.name).sort()
}

describe('compact skill catalog', () => {
  it('keeps catalog data and text aligned, without repeating the preview or replacing explicit skill instructions', async () => {
    const { ctx } = await harness({ skillCatalogLimit: 1 })
    const unregisterSkill = ctx.tools.register(fixture('skill', 'Load a skill by name'))
    let entries = [
      { name: 'formatting', description: 'Lint and format code. '.repeat(15) },
      { name: 'issue-triage', description: 'Prioritize incoming reports. 按严重程度整理用户反馈。' },
      { name: 'backup-restore', description: '从备份恢复数据库。' },
      ...Array.from({ length: 6 }, (_, i) => ({ name: `team-blue-extra-${i}`, description: 'Team Blue' })),
      { name: 'Team-Blue', description: 'Exact match' },
    ]
    let emitCatalog = true
    const explicit = createUserMessage({
      source: { kind: 'skill-invocation' } as unknown as UserMessage['source'],
      content: [{ type: 'text', text: '<skill_content>Explicit skill body</skill_content>' }],
    })
    const agent = await createAgent(ctx, 'skill-catalog')
    const steps: ToolStep[] = []
    ctx.on('system-prompt/assemble', (_assembly, { toolStep }, next) => {
      if (toolStep?.agent === agent) steps.push(toolStep)
      return next()
    })
    ctx.on('agent/pre-step', async (_step, next) => {
      const decision = await next()
      if (decision.kind === 'reject') return decision
      const catalog = createUserMessage({
        source: { kind: 'skill-catalog', form: 'catalog', entries, update: true } as unknown as UserMessage['source'],
        content: [{ type: 'text', text: entries.map(entry => entry.description).join('\n') }],
      })
      const direct = decision.messages.some(message => message.content.some(block => block.type === 'text' && block.text === '/issue-triage'))
      return { ...decision, messages: [...decision.messages, ...(emitCatalog ? [catalog] : []), ...(direct ? [explicit] : [])] }
    })
    ctx.llm.registerAdapter(['mock'], new class extends LlmAdapter {
      async *stream(): AsyncIterable<StreamChunk> { yield { type: 'finish', reason: { kind: 'stop' } } }
    }())

    const send = async (text: string) => {
      agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
      await agent.whenIdle()
    }
    const catalogs = async () => (await agent.session.readEvents()).flatMap(event =>
      event.type === 'user/message' && String(event.data.source.kind) === 'skill-catalog' ? [event.data] : [])

    await send('go')
    expect(await offered(ctx, agent)).toContain('skill_search')
    const [catalog] = await catalogs()
    expect(catalog.source).toMatchObject({ entries: [{ name: 'formatting' }], lazyToolsPreview: true })
    expect(catalog.content).toEqual([{ type: 'text', text: expect.stringContaining('skill_search') }])
    expect(JSON.stringify(catalog.content)).not.toContain('issue-triage')
    const search = await execute(ctx, agent, 'skill_search', { query: 'issue-triage' })
    expect(search.isError ? undefined : search.value).toContain('issue-triage')
    const match = await executeTool(ctx, agent, 'skill_search', { query: 'team-blue' }, signal, steps[0])
    expect(match.isError ? undefined : match.value).toBe('- Team-Blue: Exact match')
    const chineseMatch = await executeTool(ctx, agent, 'skill_search', { query: '用户反馈' }, signal, steps[0])
    expect(chineseMatch.isError ? undefined : chineseMatch.value).toBe(
      '- issue-triage: Prioritize incoming reports. 按严重程度整理用户反馈。',
    )
    expect((await execute(ctx, agent, 'skill', {})).isError).toBe(false)

    emitCatalog = false
    await send('/issue-triage')
    expect(await catalogs()).toHaveLength(1)
    expect((await agent.session.readEvents()).some(event => event.type === 'user/message' && event.data.id === explicit.id)).toBe(true)
    const retained = await executeTool(ctx, agent, 'skill_search', { query: 'issue-triage' }, signal, steps.at(-1))
    expect(retained.isError ? undefined : retained.value).toContain('issue-triage')

    emitCatalog = true
    entries = [entries[0], { name: 'different', description: 'Replacement' }]
    const reads = vi.spyOn(agent.session, 'readEvents')
    await send('changed')
    expect(reads).not.toHaveBeenCalled()
    reads.mockRestore()
    expect(await catalogs()).toHaveLength(1)
    const removed = await execute(ctx, agent, 'skill_search', { query: 'issue-triage' })
    expect(removed.isError ? undefined : removed.value).toMatch(/^No matching skills/)
    const olderStep = await executeTool(ctx, agent, 'skill_search', { query: 'issue-triage' }, signal, steps[0])
    expect(olderStep.isError ? undefined : olderStep.value).toContain('issue-triage')

    const published = (await agent.session.readEvents()).find(event => event.type === 'user/message' && event.data.id === catalog.id)!
    agent.session.append('user/message', createUserMessage({
      source: { kind: 'user' }, content: [{ type: 'text', text: 'Replacement for preview' }],
    }), { surfaceOp: { op: 'replace', startSeq: published.seq, endSeq: published.seq }, sourceEventSeqs: [published.seq] })
    await send('after surface change')
    expect(await catalogs()).toHaveLength(2)

    unregisterSkill()
    await send('loader unavailable')
    expect((await catalogs()).at(-1)?.source).not.toHaveProperty('lazyToolsPreview')
    const unavailable = await execute(ctx, agent, 'skill_search', { query: 'different' })
    expect(unavailable.isError ? undefined : unavailable.value).toMatch(/^No matching skills/)
  })

  it('keeps the host catalog if the loader disappears during a cold history read', async () => {
    const { ctx } = await harness({ skillCatalogLimit: 1 })
    const unregisterSkill = ctx.tools.register(fixture('skill', 'Load a skill by name'))
    const agent = await createAgent(ctx, 'skill-loader-removed')
    const entries = [{ name: 'one', description: 'First' }, { name: 'two', description: 'Second' }]
    const catalog = createUserMessage({
      source: { kind: 'skill-catalog', form: 'catalog', entries } as unknown as UserMessage['source'],
      content: [{ type: 'text', text: 'full host catalog' }],
    })
    ctx.on('agent/pre-step', async (_step, next) => {
      const decision = await next()
      return decision.kind === 'enter' ? { ...decision, messages: [...decision.messages, catalog] } : decision
    })
    ctx.llm.registerAdapter(['mock'], new class extends LlmAdapter {
      async *stream(): AsyncIterable<StreamChunk> { yield { type: 'finish', reason: { kind: 'stop' } } }
    }())
    const original = agent.session.readEvents.bind(agent.session)
    const reads = vi.spyOn(agent.session, 'readEvents').mockImplementationOnce(async (...args) => {
      const events = await original(...args)
      unregisterSkill()
      return events
    })
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'go' }] }))
    await agent.whenIdle()
    expect(reads).toHaveBeenCalledTimes(1)
    reads.mockRestore()
    const admitted = (await agent.session.readEvents()).find(event => event.type === 'user/message' && event.data.id === catalog.id)
    expect(admitted).toBeDefined()
    const result = await execute(ctx, agent, 'skill_search', { query: 'two' })
    expect(result.isError ? undefined : result.value).toMatch(/^No matching skills/)
  })
})

/**
 * Mount a stand-in for the Web/Desktop agent-preset plane: a scope that OWNS
 * the model-facing tools and sits ABOVE the agent, so nothing it registers is
 * visible in the global registry the plugin could read.
 */
async function mountPresetScope(ctx: Context, agent: Agent, tools: string[]) {
  const key = {}
  bindScopeParent(agent, key)
  await ctx.plugin({
    name: 'test-agent-preset',
    inject: ['tools'],
    apply(presetHost) {
      const preset = createScope(presetHost, key)
      for (const name of tools) preset.ctx.tools.register(fixture(name, `${name} from the agent preset`))
    },
  })
}

describe('tool result history', () => {
  it.each([true, false])('keeps host changes, current tools and real users across catalog churn (trim: %s)', async trimToolHistory => {
    const { ctx } = await harness({ defer: ['Defer(*)'], trimToolHistory })
    ctx.provide('tokenMeter', { estimateMessage: (m: unknown) => JSON.stringify(m).length })
    for (const name of ['lookup', 'report', 'charge', 'list', 'search', 'archive']) {
      ctx.tools.register(fixture(name, 'Inspect ' + name))
    }
    let directory = 'alpha'
    ctx.systemPrompt.context({ name: 'host:location', order: 4, interpolate: false, text: () => directory })
    ctx.llm.registerAdapter(['mock'], new class extends LlmAdapter {
      async *stream(): AsyncIterable<StreamChunk> { yield { type: 'finish', reason: { kind: 'stop' } } }
    }())
    const agent = await createAgent(ctx, 'changing-catalog')
    const { session } = agent
    const turn = async (text: string) => {
      agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
      await agent.whenIdle()
    }
    const activate = async () => execute(ctx, agent, DEFER_EXECUTE_TOOL_NAME, { toolName: 'lookup' })
    await turn('lookup')
    await activate()
    await turn('charge')
    directory = 'beta'
    await turn('report')
    await turn('archive')
    await turn('search')
    const events = await session.readEvents()
    // The disk reader rejects developer messages outside their open step.
    let position: { turn: number; step: number } | undefined
    let retired = 0
    for (const event of events) {
      if (event.type === 'step/start') position = { turn: event.data.turn, step: event.data.step }
      if (event.type === 'step/end') position = undefined
      if (event.type === 'developer/message' && event.data.message.source.kind === 'lazy-tools:retired') {
        expect(position).toEqual({ turn: event.data.turn, step: event.data.step })
        retired++
      }
    }
    expect(retired).toBe(trimToolHistory ? 4 : 0)
    const visible = session.deriveMessages()
    const snapshots = visible.filter(message => message.source.kind === 'runtime-context')
    expect(visible.filter(m => m.source.kind === 'user')).toHaveLength(5)
    expect(events.filter(e => e.type === 'user/message' && e.data.source.kind === 'runtime-context')).toHaveLength(5)
    expect(snapshots).toHaveLength(trimToolHistory ? 3 : 5)
    expect(JSON.stringify(snapshots[0])).toContain('alpha')
    expect(JSON.stringify(snapshots.at(-1))).toContain('beta')
    expect(visible.filter(m => m.source.kind === 'tool-registry')).toHaveLength(trimToolHistory ? 0 : 2)
    expect(events.filter(e => e.type === 'developer/message' && e.data.message.source.kind === 'tool-registry')).toHaveLength(2)
    expect(await offered(ctx, agent)).not.toContain('lookup')
    await activate()
    await turn('lookup')
    expect((await execute(ctx, agent, 'lookup', {})).isError).toBe(false)
    const messages = session.deriveMessages()
    const tools = session.requestHeader()?.tools
    for (const mode of ['in-history', 'addition-only', undefined] as const) {
      const projected = projectToolUpdates(messages, tools, mode, session.toolHistory())
      expect(projected.tools?.map(tool => tool.name)).toContain('lookup')
      expect(projected.messages.some(m => m.source?.kind === 'lazy-tools:retired')).toBe(false)
    }
  })

  it('uses both ends of long user messages for ranking without shortening the original text', async () => {
    const { ctx } = await harness({ defer: ['Defer(*)'] })
    for (const name of ['weather', 'package', 'archive', 'notebook', 'storage']) {
      ctx.tools.register(fixture(name, 'Lookup ' + name))
    }
    ctx.llm.registerAdapter(['mock'], new class extends LlmAdapter {
      async *stream(): AsyncIterable<StreamChunk> { yield { type: 'finish', reason: { kind: 'stop' } } }
    }())
    const agent = await createAgent(ctx, 'long-intent')
    const payload = 'data '.repeat(1500)
    for (const text of ['weather ' + payload, payload + ' notebook']) {
      agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
      await agent.whenIdle()
    }
    const messages = agent.session.deriveMessages()
    const snapshots = messages.filter(message => message.source.kind === 'runtime-context')
    expect(JSON.stringify(snapshots[0])).toContain('Candidates: weather')
    expect(JSON.stringify(snapshots.at(-1))).toContain('Candidates: notebook')
    expect(messages.filter(m => m.source.kind === 'user').map(m => m.content[0])).toEqual([
      { type: 'text', text: 'weather ' + payload },
      { type: 'text', text: payload + ' notebook' },
    ])
  })

  it.each([['graph'], ['old_graph'], ['graph', 'old_graph']].map(denied => ({ denied })))(
    'respects independent alias permissions when denying $denied', async ({ denied }) => {
      const { ctx } = await harness({ defer: ['Defer(*)'] })
      ctx.tools.register(fixture('graph', 'Query timeline'))
      ctx.tools.register(fixture('old_graph', 'Deprecated alias for graph. Query timeline'))
      const agent = await createAgent(ctx, 'alias-revoke')
      const restore = agent.ctx.tools.restrict({ deny: denied })
      ToolStep.capture(ctx.tools, agent)
      const names = ['graph', 'old_graph'].filter(name => !denied.includes(name))
      for (const filter of [{ tool_names: ['graph', 'old_graph'] }, { queries: ['query timeline'] }]) {
        const result = await execute(ctx, agent, TOOL_SEARCH_NAME, { list: true, ...filter })
        expect(result).toMatchObject({ value: { matches: names.map(name => ({ name })) } })
      }
      for (const toolName of denied) {
        expect(await execute(ctx, agent, DEFER_EXECUTE_TOOL_NAME, { toolName })).toMatchObject({ value: { status: 'not_found' } })
        expect((await execute(ctx, agent, toolName, {})).isError).toBe(true)
      }
      for (const toolName of names) {
        expect(await execute(ctx, agent, DEFER_EXECUTE_TOOL_NAME, { toolName })).toMatchObject({ value: { status: 'loaded' } })
        expect((await execute(ctx, agent, toolName, {})).isError).toBe(false)
      }
      restore()
    },
  )

  it('does not activate a retired alias by keyword when its current name is already available', async () => {
    const { ctx } = await harness({ defer: ['old_graph'] })
    ctx.tools.register(fixture('graph', 'Query timeline'))
    ctx.tools.register(fixture('old_graph', 'Deprecated alias for graph. Query timeline'))
    const agent = await createAgent(ctx, 'current-already-loaded')
    const assembly = await ctx.systemPrompt.assemble({ scope: agent })
    expect(assembly.contexts.find(section => section.name === 'lazy-tools:catalog')?.text ?? '').not.toContain('old_graph')
    await execute(ctx, agent, TOOL_SEARCH_NAME, { queries: ['query timeline'] })
    expect(await offered(ctx, agent)).not.toContain('old_graph')
    await execute(ctx, agent, TOOL_SEARCH_NAME, { queries: ['old_graph'] })
    expect(await offered(ctx, agent)).toContain('old_graph')
  })

  it.each([true, false])('keeps the raw events and only replaces stale lookups and older exact duplicates (enabled: %s)', async enabled => {
    const { ctx } = await harness({ defer: ['read'], trimToolHistory: enabled })
    ctx.provide('tokenMeter', { estimateMessage: (m: unknown) => JSON.stringify(m).length })
    ctx.tools.register(fixture('read', 'Read a document'))
    const agent = await createAgent(ctx, 'result-history')
    const { session } = agent
    const text = 'original evidence '.repeat(50)
    const seed = (turn: number, name: string, body: string, isError = false, mixed = false) => {
      const callId = ToolCallId(String(session.seq))
      const call = session.append('tool/call', { callId, name, turn, step: 1, arguments: '{}' })
      const message = createToolResultMessage({
        callId, isError, content: mixed ? [{ type: 'text', text: body }, { type: 'text', text: 'annotation' }] : [{ type: 'text', text: body }],
      })
      return session.append('tool/result', { message, turn, step: 1, meta: 'original card' },
        { sourceEventSeqs: [call.seq], surfaceOp: 'append' })
    }
    const first = seed(1, 'read', text)
    const lookup = seed(1, TOOL_SEARCH_NAME, 'catalog entry '.repeat(15))
    const keep = [
      seed(1, 'read', text + 'changed'),
      seed(1, 'read', text, true),
      seed(1, 'read', text, false, true),
      seed(1, 'another', text),
      seed(1, TOOL_SEARCH_NAME, 'not_found ' + text),
      seed(2, 'read', text + 'unique'),
      seed(3, 'read', text),
      seed(3, TOOL_SEARCH_NAME, 'new lookup '.repeat(15)),
    ]
    session.append('turn/start', { turn: 4 })
    ToolStep.capture(ctx.tools, agent)
    const end = session.seq
    ToolStep.capture(ctx.tools, agent)
    expect(session.seq).toBe(end)
    expect(session.surface.nodes).toHaveLength(keep.length + 2)
    for (const event of keep) expect(session.surface.nodes).toContain(event.seq)
    for (const event of [first, lookup]) {
      expect(session.eventAt(event.seq)).toEqual(event)
      expect(session.surface.nodes.includes(event.seq)).toBe(!enabled)
    }
    if (enabled) {
      expect(session.eventAt(session.surface.nodes[0])).toMatchObject({
        type: 'tool/result', sourceEventSeqs: [first.seq],
        data: { meta: 'original card', message: { toolCallId: first.data.message.toolCallId, content: [{ text: expect.stringContaining('repeated later') }] } },
      })
      expect(session.deriveMessages()[1].content).toMatchObject([{ text: expect.stringContaining('reload') }])
    }
  })
})

describe('activation lifetime', () => {
  it('unloads idle tools, renews real uses and rediscovers via groups and keywords', async () => {
    const { ctx } = await harness({
      defer: ['Defer(*)'], noDefer: ['core'],
      toolRoutes: [{ route: 'files/search', names: ['lookup'] }],
    })
    ctx.tools.register(fixture('lookup', 'Search local worksheets'))
    ctx.tools.register(fixture('core', 'Always available'))
    const agent = await createAgent(ctx, 'expiry')
    const requests: GenerateOptions[] = []
    ctx.llm.registerAdapter(['mock'], new class extends LlmAdapter {
      async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
        requests.push(options)
        yield { type: 'finish', reason: { kind: 'stop' } }
      }
    }())
    const send = async () => {
      agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
      await agent.whenIdle()
      const names = requests.at(-1)?.tools?.map(tool => tool.name)
      expect(names).toEqual(expect.arrayContaining(['core', TOOL_SEARCH_NAME, DEFER_EXECUTE_TOOL_NAME]))
      return names
    }
    expect(await send()).not.toContain('lookup')
    await execute(ctx, agent, DEFER_EXECUTE_TOOL_NAME, { toolName: 'lookup' })
    expect(await send()).toContain('lookup')
    expect((await execute(ctx, agent, 'lookup', {})).isError).toBe(false)
    expect(await send()).toContain('lookup')
    expect(await send()).not.toContain('lookup')
    expect(JSON.stringify(requests.at(-1)?.messages)).toContain('Reload first: lookup')
    expect((await execute(ctx, agent, 'lookup', {})).isError).toBe(true)
    const browse = await execute(ctx, agent, TOOL_SEARCH_NAME, { group: 'files/search' })
    expect(browse.isError ? undefined : browse.value).toMatchObject({ matches: [{ name: 'lookup', status: 'deferred' }] })
    expect(await offered(ctx, agent)).not.toContain('lookup')
    const reload = await execute(ctx, agent, TOOL_SEARCH_NAME, { queries: ['worksheets'] })
    expect(reload.isError ? undefined : reload.value).toMatchObject({ matches: [{ name: 'lookup', status: 'loaded' }] })
    const context = await ctx.systemPrompt.assemble({ scope: agent })
    expect(context.contexts.find(section => section.name === 'lazy-tools:catalog')?.text).not.toContain('Reload first')
    expect(await send()).toContain('lookup')
    expect((await execute(ctx, agent, 'lookup', {})).content).toEqual([{ type: 'text', text: 'ran:lookup' }])
  })

  it('forgets expired hints and blocks discovery while an independent rule denies the tool', async () => {
    const { ctx } = await harness({ defer: ['lookup'] })
    ctx.tools.register(fixture('lookup', 'Private records'))
    const agent = await createAgent(ctx, 'revoke-expired')
    const activate = () => execute(ctx, agent, DEFER_EXECUTE_TOOL_NAME, { toolName: 'lookup' })
    expect(await activate()).toMatchObject({ value: { status: 'loaded' } })
    agent.session.append('turn/start', { turn: 2 })
    ToolStep.capture(ctx.tools, agent)
    const catalog = async () => (await ctx.systemPrompt.assemble({ scope: agent }))
      .contexts.find(section => section.name === 'lazy-tools:catalog')?.text ?? ''
    expect(await catalog()).toContain('Reload first: lookup')
    const restore = agent.ctx.tools.restrict({ deny: ['lookup'] })
    ToolStep.capture(ctx.tools, agent)
    expect(await catalog()).not.toContain('lookup')
    expect(await execute(ctx, agent, TOOL_SEARCH_NAME, { queries: ['private'] })).toMatchObject({ value: { matches: [] } })
    expect(await activate()).toMatchObject({ value: { status: 'not_found' } })
    expect((await execute(ctx, agent, 'lookup', {})).isError).toBe(true)
    restore()
    ToolStep.capture(ctx.tools, agent)
    expect(await catalog()).not.toContain('Reload first')
    expect(await offered(ctx, agent)).not.toContain('lookup')
    expect(await activate()).toMatchObject({ value: { status: 'loaded' } })
  })

  it('can retain activations indefinitely but never transfers one across an unregister', async () => {
    const { ctx } = await harness({ defer: ['lookup'], idleTurns: 0 })
    const remove = ctx.tools.register(fixture('lookup', 'First provider'))
    const agent = await createAgent(ctx, 'keep-activated')
    await execute(ctx, agent, TOOL_SEARCH_NAME, { tool_names: ['lookup'] })
    agent.session.append('turn/start', { turn: 99 })
    ToolStep.capture(ctx.tools, agent)
    expect(await offered(ctx, agent)).toContain('lookup')
    remove()
    ctx.tools.register(fixture('lookup', 'Different provider'))
    expect(await offered(ctx, agent)).not.toContain('lookup')
  })
})

describe('deferred tool loading', () => {
  it('withholds ambiguous suggestions while preserving both routes through search', async () => {
    const { ctx } = await harness({ defer: ['seat_*'] })
    for (let i = 0; i < 7; i++) ctx.tools.register(fixture('seat_' + i, 'Find room capacity'))
    const agent = await createAgent(ctx, 'ambiguous')
    let first = ''
    ctx.llm.registerAdapter(['mock'], new class extends LlmAdapter {
      async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
        first = JSON.stringify(options.messages)
        yield { type: 'finish', reason: { kind: 'stop' } }
      }
    }())
    agent.followup(createUserMessage({
      source: { kind: 'user' }, content: [{ type: 'text', text: 'room capacity' }],
    }))
    await agent.whenIdle()
    expect(first).toContain('other=7')
    expect(first).not.toContain('seat_0')
    const preview = await execute(ctx, agent, TOOL_SEARCH_NAME, { list: true, queries: ['room capacity'], top_k: 2 })
    expect(preview.isError ? undefined : preview.value).toMatchObject({
      matches: [{ name: 'seat_0' }, { name: 'seat_1' }], remainingDeferred: 7,
    })
  })

  it('expands only the chosen branch, keeps private names out and allows exact shortcuts', async () => {
    const { ctx } = await harness({
      defer: ['Defer(*)'],
      noDefer: [],
      toolRoutes: [
        { route: 'files/archive', names: ['alpha', 'beta', 'invisible'] },
        { route: 'files/unsafe<mark>', names: ['read'] },
      ],
    })
    for (const name of ['glob', 'grep', 'edit', 'write', 'read', 'alpha', 'beta']) {
      ctx.tools.register(fixture(name, 'Example operation.'))
    }
    const agent = await createAgent(ctx, 'branch')
    const browse = async (group: string) => {
      const result = await execute(ctx, agent, TOOL_SEARCH_NAME, { group })
      if (result.isError) throw new Error(result.error.message)
      return result.value
    }
    expect(await browse('/')).toMatchObject({ groups: ['files'], matches: [] })
    const level = await browse('files')
    expect(level).toMatchObject({
      groups: ['files/archive', 'files/edit', 'files/read', 'files/search'], matches: [], remainingDeferred: 7,
    })
    expect(JSON.stringify(level)).not.toContain('invisible')
    expect(await browse('files/archive')).toMatchObject({ matches: [{ name: 'alpha' }, { name: 'beta' }] })
    expect(await browse('files/search')).toMatchObject({ matches: [{ name: 'glob' }, { name: 'grep' }] })
    expect(await offered(ctx, agent)).not.toContain('glob')
    await execute(ctx, agent, DEFER_EXECUTE_TOOL_NAME, { toolName: 'grep' })
    expect(await offered(ctx, agent)).toContain('grep')
    expect(await browse('files/search')).toMatchObject({ matches: [
      { name: 'glob', status: 'deferred' }, { name: 'grep', status: 'already_loaded' },
    ] })
  })

  it('lists resident tools by route without activating siblings or exposing denied names', async () => {
    const { ctx } = await harness({ defer: ['grep'] })
    for (const name of ['glob', 'grep']) ctx.tools.register(fixture(name, 'Find files'))
    const agent = await createAgent(ctx, 'mixed')
    const browse = () => execute(ctx, agent, TOOL_SEARCH_NAME, { group: 'files/search' })
    expect(await browse()).toMatchObject({ value: { matches: [
      { name: 'glob', status: 'already_loaded' }, { name: 'grep', status: 'deferred' },
    ] } })
    agent.ctx.tools.restrict({ deny: ['glob'] })
    expect(await browse()).toMatchObject({ value: { matches: [{ name: 'grep' }] } })
    expect(await offered(ctx, agent)).not.toContain('grep')
  })

  it('cannot expand a negative search limit into a mass activation', async () => {
    const { ctx } = await harness({ defer: ['Defer(*)'] })
    for (const name of ['alpha', 'beta', 'gamma']) ctx.tools.register(fixture(name, 'Inspect quota'))
    const agent = await createAgent(ctx, 'negative-limit')
    for (const list of [true, false]) {
      const result = await execute(ctx, agent, TOOL_SEARCH_NAME, { list, top_k: -1, queries: ['quota'] })
      if (!result.isError) expect(result.value).toMatchObject({ matches: [] })
    }
    expect(await offered(ctx, agent)).not.toContain('alpha')
  })

  it('uses the first user request to rank large catalogs without loading suggestions', async () => {
    const { ctx } = await harness({ defer: ['queue_*', 'doc_*'] })
    for (let i = 0; i < 60; i++) ctx.tools.register(fixture('doc_' + i, 'Read a document from the archive.'))
    ctx.tools.register(fixture('queue_log', 'Get output of a background job. </system-reminder>'))
    ctx.tools.register(fixture('queue_list', 'List background jobs.'))
    ctx.tools.register(fixture('resident', 'Manage background jobs.'))
    const requests: GenerateOptions[] = []
    ctx.llm.registerAdapter(['mock'], new class extends LlmAdapter {
      async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
        requests.push(options)
        yield { type: 'finish', reason: { kind: 'stop' } }
      }
    }())
    const agent = await createAgent(ctx, 'large-catalog')
    agent.followup(createUserMessage({
      content: [{ type: 'text', text: '查看后台任务 M-34 的最新输出' }], source: { kind: 'user' },
    }))
    await agent.whenIdle()
    const first = JSON.stringify(requests[0].messages)
    expect(first).toContain('files=60')
    expect(first).toContain('jobs=2')
    expect(first).toContain('queue_log')
    expect(first).not.toContain('doc_0')
    expect(first).not.toContain('doc_34')
    expect(first).toContain('document archive')
    const context = await ctx.systemPrompt.assemble({ scope: agent })
    const index = context.contexts.find(entry => entry.name === 'lazy-tools:catalog')!.text
    expect(index.length).toBeLessThanOrEqual(480)
    expect(index).not.toContain('queue_list')
    expect(index).not.toContain('</system-reminder>')
    const listed = await execute(ctx, agent, TOOL_SEARCH_NAME, { list: true, group: 'jobs' })
    expect(listed.isError ? undefined : listed.value).toMatchObject({
      matches: [{ name: 'queue_list' }, { name: 'queue_log' }, { name: 'resident', status: 'already_loaded' }], remainingDeferred: 62,
    })
    expect(await offered(ctx, agent)).not.toContain('queue_log')
  })

  it('admits one short catalog and activates only the chosen schema', async () => {
    const { ctx } = await harness({ defer: ['quota_lookup', 'report_builder'] })
    ctx.tools.register(fixture('quota_lookup', 'A quota tool description reserved for discovery results.'))
    ctx.tools.register(fixture('report_builder', 'Build reports.'))
    const requests: GenerateOptions[] = []
    ctx.llm.registerAdapter(['mock'], new class extends LlmAdapter {
      async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
        requests.push(options)
        yield { type: 'finish', reason: { kind: 'stop' } }
      }
    }())
    const agent = await createAgent(ctx, 'catalog-requests')
    const send = async () => {
      agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
      await agent.whenIdle()
    }

    await send()
    expect(requests[0].tools?.map(({ name }) => name)).not.toContain('quota_lookup')
    expect(JSON.stringify(requests[0].messages)).toContain('On-demand tools')
    expect(JSON.stringify(requests[0].messages)).toContain('quota_lookup')
    expect(JSON.stringify(requests[0].messages)).toContain('A quota tool description')
    const listed = await execute(ctx, agent, TOOL_SEARCH_NAME, { list: true })
    expect(listed.isError ? undefined : listed.value).toMatchObject({
      matches: expect.arrayContaining([{ name: 'quota_lookup', description: expect.any(String), status: 'deferred', required: [] }]),
    })
    expect(await offered(ctx, agent)).not.toContain('quota_lookup')
    const activated = await execute(ctx, agent, TOOL_SEARCH_NAME, { tool_names: ['quota_lookup'] })
    expect(activated.isError ? undefined : activated.value).toMatchObject({ matches: [{ status: 'loaded' }] })

    await send()
    expect(requests[1].tools?.map(({ name }) => name)).toContain('quota_lookup')
    const catalogs = (request: GenerateOptions) => request.messages.filter(message =>
      message.content.some(block => block.type === 'text' && block.text.includes('On-demand tools')))
    expect(catalogs(requests[1])).toHaveLength(1)
    expect((await execute(ctx, agent, 'quota_lookup', {})).isError).toBe(false)

    await execute(ctx, agent, DEFER_EXECUTE_TOOL_NAME, { toolName: 'report_builder' })
    await send()
    expect(requests[2].tools?.map(({ name }) => name)).toContain('report_builder')
    expect(catalogs(requests[2])).toHaveLength(1)
  })

  it('hides deferred globals from the model-facing assembly and blocks a direct call with a hint', async () => {
    const { ctx } = await harness({ defer: ['glob'] })
    ctx.tools.register(fixture('read_file', 'Read a local file'))
    ctx.tools.register(fixture('glob', 'Find files by pattern'))
    const agent = await createAgent(ctx, 'hidden')

    expect(await offered(ctx, agent)).toEqual(
      ['read_file', TOOL_SEARCH_NAME, DEFER_EXECUTE_TOOL_NAME].sort(),
    )
    const blocked = await execute(ctx, agent, 'glob', {})
    expect(blocked.isError).toBe(true)
    if (!blocked.isError) throw new Error('expected blocked direct call')
    expect(blocked.error.message).toMatch(/deferred and not yet loaded/)
  })

  it('loads a tool via a Chinese tool_search phrase and offers it on the next request', async () => {
    const { ctx } = await harness({ defer: ['glob', 'database_backup'] })
    ctx.tools.register(fixture('read_file', 'Read a local file'))
    ctx.tools.register(fixture('glob', 'Find files by pattern. 使用通配符搜索工作区文件。'))
    ctx.tools.register(fixture('database_backup', '创建并验证数据库备份。'))
    const agent = await createAgent(ctx, 'search')

    const found = await execute(ctx, agent, TOOL_SEARCH_NAME, { queries: ['搜索工作区文件'] })
    expect(found.isError ? undefined : found.value).toMatchObject({
      matches: [{ name: 'glob', status: 'loaded' }],
      remainingDeferred: 1,
    })
    const names = await offered(ctx, agent)
    expect(names).toContain('glob')
    expect(names).not.toContain('database_backup')
    const ran = await execute(ctx, agent, 'glob', {})
    expect(ran.isError).toBe(false)
  })

  it('activates a deferred tool by name via defer_execute_tool', async () => {
    const { ctx } = await harness({ defer: ['glob'] })
    ctx.tools.register(fixture('glob', 'Find files by pattern'))
    const agent = await createAgent(ctx, 'activate')

    const activated = await execute(ctx, agent, DEFER_EXECUTE_TOOL_NAME, { toolName: 'glob' })
    expect(activated.isError ? undefined : activated.value).toMatchObject({
      toolName: 'glob',
      status: 'loaded',
    })
    expect(await offered(ctx, agent)).toContain('glob')
    const ran = await execute(ctx, agent, 'glob', {})
    expect(ran.isError).toBe(false)
  })

  it('gives keyword search slots to deferred tools and still looks up active tools by exact name', async () => {
    const { ctx } = await harness({ defer: ['workspace_lookup', 'workspace_metadata'] })
    ctx.tools.register(fixture('file_search', 'Find file names by pattern.'))
    ctx.tools.register(fixture('workspace_lookup', 'Search file contents across the workspace.'))
    ctx.tools.register(fixture('workspace_metadata', 'Browse file metadata.'))
    const agent = await createAgent(ctx, 'search-deferred-only')

    const found = await execute(ctx, agent, TOOL_SEARCH_NAME, { queries: ['file search', 'file search'], top_k: 1 })
    expect(found.isError ? undefined : found.value).toMatchObject({
      matches: [{ name: 'workspace_lookup', status: 'loaded' }],
      remainingDeferred: 1,
    })
    const exact = await execute(ctx, agent, TOOL_SEARCH_NAME, { tool_names: ['file_search'] })
    expect(exact.isError ? undefined : exact.value).toMatchObject({
      matches: [{ name: 'file_search', status: 'already_loaded' }],
      remainingDeferred: 1,
    })
  })

  it('reports not_found for a tool an independent restriction denies', async () => {
    const { ctx } = await harness({ defer: ['Defer(*)'] })
    ctx.tools.register(fixture('public_lookup', 'Find public records'))
    ctx.tools.register(fixture('secret_lookup', 'Find private secret records'))
    const handle = await ctx.agents.create({
      sessionId: SessionId('filtered'),
      agentOptions: { provider: 'mock', model: 'mock' },
      setup(agentCtx) { agentCtx.tools.restrict({ deny: ['secret_lookup'] }) },
    })

    const found = await execute(ctx, handle.agent, TOOL_SEARCH_NAME, { tool_names: ['secret_lookup'] })
    expect(found.isError ? undefined : found.value).toMatchObject({
      matches: [{ name: 'secret_lookup', status: 'not_found' }],
    })
    expect(await offered(ctx, handle.agent)).not.toContain('secret_lookup')
    const assembly = await ctx.systemPrompt.assemble({ scope: handle.agent })
    const preview = assembly.contexts.find(({ name }) => name === 'lazy-tools:catalog')?.text
    expect(preview).toContain('public_lookup')
    expect(preview).not.toContain('secret_lookup')
    const listed = await execute(ctx, handle.agent, TOOL_SEARCH_NAME, { list: true })
    expect(JSON.stringify(listed)).not.toContain('secret_lookup')
    await handle.dispose()
  })

  it('preserves the Chat root allowlist when discovery is excluded', async () => {
    const { ctx } = await harness({ defer: ['Defer(*)'] })
    ctx.tools.register(fixture('web_fetch', 'Fetch a page'))
    ctx.tools.register(fixture('workspace_tool', 'Project-only tool'))
    const handle = await ctx.agents.create({
      sessionId: SessionId('chat'),
      agentOptions: { provider: 'mock', model: 'mock' },
      setup(agentCtx) {
        const root = new NativeToolRegistry()
        agentCtx.tools.setRoot({
          register: root.register.bind(root),
          include: root.include.bind(root),
          get: (name, scope) => name === 'web_fetch' ? root.get(name, scope) : undefined,
          getAll: (scope) => root.getAll(scope).filter(({ name }) => name === 'web_fetch'),
        })
      },
    })

    const agent = handle.agent
    const assembly = await ctx.systemPrompt.assemble({ scope: agent, toolStep: ToolStep.capture(ctx.tools, agent) })
    expect(assembly.tools.map(({ name }) => name)).toEqual(['web_fetch'])
    expect(assembly.contexts.find(({ name }) => name === 'lazy-tools:catalog')?.text ?? '').toBe('')
    expect((await execute(ctx, agent, 'web_fetch', {})).isError).toBe(false)
    await handle.dispose()
  })

  it('keeps the MCP loader and the tool it registers in the agent scope callable', async () => {
    const { ctx } = await harness({ defer: ['Defer(*)'] })
    const loader = 'mcp__example__load_tools'
    ctx.tools.register({
      ...fixture(loader, 'Load tools from the MCP server'),
      guidance: { section: 'mcp:example:tools', order: 'MCP_SERVERS', text: 'MCP tool catalog' },
    })
    const agent = await createAgent(ctx, 'mcp-load')
    const loaded = 'mcp__example__lookup'
    expect(await offered(ctx, agent)).toContain(loader)
    agent.ctx.tools.register(fixture(loaded, 'Loaded on demand'))
    expect(await offered(ctx, agent)).toContain(loaded)
    expect((await execute(ctx, agent, loaded, {})).isError).toBe(false)
    ctx.tools.register(fixture('inherited_tool', 'Deferred host tool'))
    const nextStep = ToolStep.capture(ctx.tools, agent)
    const names = nextStep.declarations.map(({ name }) => name)
    expect(names).toContain(loaded)
    expect(names).not.toContain('inherited_tool')
    const status = await execute(ctx, agent, TOOL_SEARCH_NAME, { tool_names: [loaded] })
    expect(status.isError ? undefined : status.value).toMatchObject({
      matches: [{ name: loaded, status: 'already_loaded' }],
    })
  })

  it('keeps tools registered directly in the selected root callable', async () => {
    const { ctx } = await harness({ defer: ['Defer(*)'] })
    ctx.tools.register(fixture('inherited_tool', 'Deferred host tool'))
    const handle = await ctx.agents.create({
      sessionId: SessionId('custom-root'),
      agentOptions: { provider: 'mock', model: 'mock' },
      setup(agentCtx) {
        const root = new NativeToolRegistry()
        root.register(fixture('root_tool', 'Registered directly in the root'))
        agentCtx.tools.setRoot(root)
      },
    })
    try {
      const { agent } = handle
      const toolStep = ToolStep.capture(ctx.tools, agent)
      const assembly = await ctx.systemPrompt.assemble({ scope: agent, toolStep })
      expect(assembly.tools.map(({ name }) => name)).toContain('root_tool')
      expect(assembly.tools.map(({ name }) => name)).not.toContain('inherited_tool')
      expect((await execute(ctx, agent, 'root_tool', {})).isError).toBe(false)
    } finally {
      await handle.dispose()
    }
  })

  it('reports not_found for a name that does not exist', async () => {
    const { ctx } = await harness({ defer: ['Defer(*)'] })
    ctx.tools.register(fixture('read_file', 'Read a local file'))
    const agent = await createAgent(ctx, 'typo')

    const found = await execute(ctx, agent, TOOL_SEARCH_NAME, { tool_names: ['reed_file'] })
    expect(found.isError ? undefined : found.value).toMatchObject({
      matches: [{ name: 'reed_file', status: 'not_found' }],
    })
  })

  it('defers tools that live in an ancestor (agent-preset) scope, not the global registry', async () => {
    // The Web/Desktop surfaces register model-facing tools in the session's
    // preset scope, so the global registry reads zero of them. Deferral must
    // still see and hide them.
    const { ctx } = await harness({ defer: ['Defer(*)'], noDefer: [] })
    const agent = await createAgent(ctx, 'preset-plane')
    ctx.tools.register(fixture('global_echo', 'A host-plane tool'))

    await mountPresetScope(ctx, agent, ['read', 'bash', 'glob'])

    expect(ctx.tools.getAll().map(schema => schema.name)).toEqual(['global_echo'])
    expect(await offered(ctx, agent)).toEqual([TOOL_SEARCH_NAME, DEFER_EXECUTE_TOOL_NAME].sort())

    const found = await execute(ctx, agent, TOOL_SEARCH_NAME, { tool_names: ['glob'] })
    expect(found.isError ? undefined : found.value).toMatchObject({
      matches: [{ name: 'glob', status: 'loaded' }],
    })
    expect(await offered(ctx, agent)).toContain('glob')
    expect(await offered(ctx, agent)).not.toContain('bash')
  })

  it('keeps noDefer tools from an ancestor scope offered', async () => {
    const { ctx } = await harness({ defer: ['Defer(*)'], noDefer: ['bash'] })
    const agent = await createAgent(ctx, 'preset-nodefer')
    await mountPresetScope(ctx, agent, ['bash', 'glob'])

    const names = await offered(ctx, agent)
    expect(names).toContain('bash')
    expect(names).not.toContain('glob')
  })

  it('picks up tools registered after the agent was created', async () => {
    const { ctx } = await harness({ defer: ['mcp_*'] })
    ctx.tools.register(fixture('read_file', 'Read a local file'))
    const agent = await createAgent(ctx, 'late')

    ctx.tools.register(fixture('mcp_late', 'Late MCP-style remote capability'))
    expect(await offered(ctx, agent)).not.toContain('mcp_late')
    const found = await execute(ctx, agent, TOOL_SEARCH_NAME, { tool_names: ['mcp_late'] })
    expect(found.isError ? undefined : found.value).toMatchObject({
      matches: [{ name: 'mcp_late', status: 'loaded' }],
    })
    expect(await offered(ctx, agent)).toContain('mcp_late')
  })

  it('noDefer keeps a tool active under Defer(*)', async () => {
    const { ctx } = await harness({ defer: ['Defer(*)'], noDefer: ['bash'] })
    ctx.tools.register(fixture('bash', 'Run a shell command'))
    ctx.tools.register(fixture('glob', 'Find files by pattern'))
    const agent = await createAgent(ctx, 'nodefer')

    const names = await offered(ctx, agent)
    expect(names).toContain('bash')
    expect(names).not.toContain('glob')
    const ran = await execute(ctx, agent, 'bash', {})
    expect(ran.isError).toBe(false)
  })

  it('an empty defer config leaves every tool offered and callable', async () => {
    // "Turn deferring off" is spelled `defer: []` — there is no separate switch,
    // because an empty list already says exactly this.
    const { ctx } = await harness({ defer: [] })
    ctx.tools.register(fixture('glob', 'Find files by pattern'))
    const agent = await createAgent(ctx, 'disabled')

    expect(await offered(ctx, agent)).toContain('glob')
    const ran = await execute(ctx, agent, 'glob', {})
    expect(ran.isError).toBe(false)
  })

  it('an empty defer config withholds nothing', async () => {
    const { ctx } = await harness({ defer: [] })
    ctx.tools.register(fixture('read_file', 'Read a local file'))
    const agent = await createAgent(ctx, 'no-defer')

    ctx.tools.register(fixture('mcp_late', 'Late-registered capability'))
    const names = await offered(ctx, agent)
    expect(names).toContain('read_file')
    expect(names).toContain('mcp_late')
  })

  it('guard tools are never deferred even under Defer(*)', async () => {
    const { ctx } = await harness({ defer: ['Defer(*)'], noDefer: [] })
    ctx.tools.register(fixture('custom_tool', 'A custom tool'))
    const agent = await createAgent(ctx, 'guards')

    expect(await offered(ctx, agent)).toEqual([TOOL_SEARCH_NAME, DEFER_EXECUTE_TOOL_NAME].sort())
  })

  it('a zero-config install keeps the shipped core callable and defers the long tail', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(AgentLoop, {})
    ctx.tools.register(fixture('read', 'Read a local file'))
    ctx.tools.register(fixture('glob', 'Find files by pattern'))
    ctx.tools.register(fixture('read_image', 'Read an image'))
    ctx.tools.register(fixture('subagent', 'Spawn a subagent'))
    ctx.tools.register(fixture('codex_sketch', 'Heavy design tool'))

    // No configuration at all: the shipped preset must be in effect.
    await ctx.plugin(LazyTools)

    const agent = await createAgent(ctx, 'preset-default')
    const names = await offered(ctx, agent)
    expect(names).toContain('read')
    expect(names).toContain('glob')
    expect(names).toContain('subagent')
    expect(names).toContain(TOOL_SEARCH_NAME)
    expect(names).toContain(DEFER_EXECUTE_TOOL_NAME)
    expect(names).toContain('read_image')
    expect(names).not.toContain('codex_sketch')

    const found = await execute(ctx, agent, TOOL_SEARCH_NAME, { tool_names: ['codex_sketch'] })
    expect(found.isError ? undefined : found.value).toMatchObject({
      matches: [{ name: 'codex_sketch', status: 'loaded' }],
    })
    expect(await offered(ctx, agent)).toContain('codex_sketch')
  })

  it('an explicit defer config replaces the shipped preset', async () => {
    const { ctx } = await harness({ defer: ['glob'] })
    ctx.tools.register(fixture('read', 'Read a local file'))
    ctx.tools.register(fixture('glob', 'Find files by pattern'))
    const agent = await createAgent(ctx, 'preset-replaced')

    // glob ships in the preset core, but naming `defer` takes over completely.
    const names = await offered(ctx, agent)
    expect(names).toContain('read')
    expect(names).not.toContain('glob')
  })

  it('hot-loads existing agents and restores the original surface on plugin disposal', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(AgentLoop, {})
    ctx.tools.register(fixture('read_file', 'Read a local file'))
    ctx.tools.register(fixture('glob', 'Find files by pattern'))
    const agent = await createAgent(ctx, 'hot-load')
    expect(await offered(ctx, agent)).toEqual(['glob', 'read_file'])

    const plugin = await ctx.plugin(LazyTools, { defer: ['glob'] })
    expect(await offered(ctx, agent)).not.toContain('glob')
    await plugin.dispose()
    expect(await offered(ctx, agent)).toEqual(['glob', 'read_file'])
  })

  it('leaves agents it never installed on untouched', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(AgentLoop, {})
    ctx.tools.register(fixture('glob', 'Find files by pattern'))
    const agent = await createAgent(ctx, 'unmanaged')

    // An agent that arrives while no plugin instance is mounted stays untouched.
    expect(await offered(ctx, agent)).toContain('glob')
  })

  it('handles duplicate lifecycle notifications and an already-uninstalled agent', async () => {
    const { ctx } = await harness({ defer: ['glob'] })
    ctx.tools.register(fixture('glob', 'Find files by pattern'))
    const agent = await createAgent(ctx, 'duplicate')
    expect(() => { ctx.emit('agent/created', { agent }) }).not.toThrow()
    expect(await offered(ctx, agent)).not.toContain('glob')
    ctx.emit('agent/disposed', { agent })
    expect(await offered(ctx, agent)).toContain('glob')
    expect(() => { ctx.emit('agent/disposed', { agent }) }).not.toThrow()
  })
  it('never defers or blocks agy_tool (AGY bridge mirror tool)', async () => {
    const { ctx } = await harness({ defer: ['Defer(*)'] })
    ctx.tools.register(fixture('agy_tool', 'Antigravity bridge mirror tool'))
    ctx.tools.register(fixture('some_tool', 'A deferred tool'))
    const agent = await createAgent(ctx, 'agy-test')

    // agy_tool is offered, some_tool is deferred
    const tools = await offered(ctx, agent)
    expect(tools).toContain('agy_tool')
    expect(tools).not.toContain('some_tool')

    // agy_tool is callable directly without being blocked
    const ran = await execute(ctx, agent, 'agy_tool', {})
    expect(ran.isError).toBe(false)
    if (!ran.isError) {
      expect(ran.value).toEqual([{ type: 'text', text: 'ran:agy_tool' }])
    }
  })

  it('calls downstream system-prompt/assemble waterfall listeners without vetoing the chain', async () => {
    const { ctx } = await harness({ defer: ['alpha'] })
    ctx.tools.register(fixture('alpha', 'deferred tool'))
    ctx.tools.register(fixture('beta', 'active tool'))
    const agent = await createAgent(ctx, 'downstream-test')

    let downstreamCalled = false
    ctx.on('system-prompt/assemble', async (assembly, _context, next) => {
      downstreamCalled = true
      const res = typeof next === 'function' ? await next() : assembly
      return {
        ...res,
        sections: [...(res.sections ?? []), { name: 'downstream:section', text: 'hello from downstream' }],
      }
    })

    const assembly = await ctx.systemPrompt.assemble({ scope: agent })
    expect(downstreamCalled).toBe(true)
    expect(assembly.sections?.some(s => s.name === 'downstream:section')).toBe(true)
    expect(assembly.tools.map(t => t.name)).not.toContain('alpha')
    expect(assembly.tools.map(t => t.name)).toContain('beta')
  })

  it('retries an initially unreadable catalog before the first step captures tools', async () => {
    const { ctx } = await harness({ defer: ['glob'] })
    ctx.tools.register(fixture('glob', 'Find files by pattern'))
    const original = ctx.tools.getAll
    let readable = false
    ctx.tools.getAll = function (scope) {
      if (scope !== undefined && !readable) throw new Error('catalog temporarily unavailable')
      return original.call(this, scope)
    }
    try {
      const agent = await createAgent(ctx, 'unreadable-catalog')
      expect(() => ToolStep.capture(ctx.tools, agent)).toThrow('catalog temporarily unavailable')

      readable = true
      const requests: GenerateOptions[] = []
      ctx.llm.registerAdapter(['mock'], new class extends LlmAdapter {
        async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
          requests.push(options)
          yield { type: 'finish', reason: { kind: 'stop' } }
        }
      }())
      agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
      await agent.whenIdle()
      expect(requests).toHaveLength(1)
      expect(requests[0].tools?.map(({ name }) => name).sort()).toEqual(
        [TOOL_SEARCH_NAME, DEFER_EXECUTE_TOOL_NAME].sort(),
      )
      const search = await execute(ctx, agent, TOOL_SEARCH_NAME, { tool_names: ['glob'] })
      expect(search.isError ? undefined : search.value).toMatchObject({
        matches: [{ name: 'glob', status: 'loaded' }],
      })
    } finally {
      ctx.tools.getAll = original
    }
  })

  it('keeps the existing mask when a registry read fails during refresh', async () => {
    const { ctx } = await harness({ defer: ['Defer(*)'] })
    ctx.tools.register(fixture('old_deferred', 'Deferred before the refresh'))
    const agent = await createAgent(ctx, 'refresh-read-failure')
    const original = ctx.tools.getAll
    let failOnce = true
    ctx.tools.getAll = function (scope) {
      if (scope === agent && failOnce) {
        failOnce = false
        throw new Error('catalog temporarily unavailable')
      }
      return original.call(this, scope)
    }
    try {
      ctx.tools.register(fixture('new_deferred', 'Deferred after the refresh'))
      expect(failOnce).toBe(false)
      expect(ctx.tools.get('old_deferred', agent)).toBeUndefined()

      const toolStep = ToolStep.capture(ctx.tools, agent)
      const assembly = await ctx.systemPrompt.assemble({ scope: agent, toolStep })
      expect(assembly.tools.map(({ name }) => name)).toEqual(
        expect.arrayContaining([TOOL_SEARCH_NAME, DEFER_EXECUTE_TOOL_NAME]),
      )
      expect(assembly.tools.map(({ name }) => name)).not.toContain('old_deferred')
      expect(assembly.tools.map(({ name }) => name)).not.toContain('new_deferred')
    } finally {
      ctx.tools.getAll = original
    }
  })

  it('keeps the old mask when replacement is rejected, then repairs before capture', async () => {
    const { ctx } = await harness({ defer: ['Defer(*)'] })
    ctx.tools.register(fixture('old_deferred', 'Deferred before the refresh'))
    const agent = await createAgent(ctx, 'refresh-mask-failure')
    const { layers } = ctx.tools as unknown as {
      layers: { effect(...args: [Context, unknown, { label?: string }]): () => void }
    }
    const original = layers.effect
    let inactive = true
    let rejected = 0
    layers.effect = function (...args) {
      if (inactive && args[2].label === 'lazy-tools: deferred tool restriction') {
        rejected += 1
        throw new Error('cannot create effect on inactive context')
      }
      return original.call(this, ...args)
    }
    try {
      ctx.tools.register(fixture('new_deferred', 'Deferred after the refresh'))
      expect(rejected).toBe(1)
      expect(ctx.tools.get('old_deferred', agent)).toBeUndefined()
      expect(() => ToolStep.capture(ctx.tools, agent)).toThrow('inactive context')

      inactive = false
      const toolStep = ToolStep.capture(ctx.tools, agent)
      const assembly = await ctx.systemPrompt.assemble({ scope: agent, toolStep })
      expect(assembly.tools.map(({ name }) => name).sort()).toEqual(
        [TOOL_SEARCH_NAME, DEFER_EXECUTE_TOOL_NAME].sort(),
      )
    } finally {
      layers.effect = original
    }
  })
})

describe('DSH conditional tool visibility', () => {
  it('refreshes silent changes before capture and projects the catalog only to the owning agent', async () => {
    const { ctx } = await harness({ defer: ['document_render'] })
    const office = new AgentToolRegistry()
    office.register(fixture('document_render', 'Render a document'))
    ctx.tools.include(office)
    const agent = await createAgent(ctx, 'office-catalog')
    const other = await createAgent(ctx, 'other-catalog')
    async function catalog(current: Agent) {
      const toolStep = ToolStep.capture(ctx.tools, current)
      const assembly = await ctx.systemPrompt.assemble({ scope: current, toolStep })
      expect(assembly.tools.map(tool => tool.name)).not.toContain('document_render')
      return assembly.contexts.find(section => section.name === 'lazy-tools:catalog')?.text
    }
    office.set(agent, ['document_render'])
    expect(await catalog(agent)).toContain('Render a document')
    expect(await catalog(other)).toBe('')
    office.set(agent, [])
    expect(await catalog(agent)).toBe('')
  })

  it('tracks Office tools added or withdrawn without a tools/change event for just one agent', async () => {
    const { ctx } = await harness()
    const office = new AgentToolRegistry()
    office.register(fixture('document_render', 'Render a document'))
    ctx.tools.include(office)
    const agent = await createAgent(ctx, 'office')
    const other = await createAgent(ctx, 'other')
    const status = async (target: Agent, expected: string) => {
      const result = await execute(ctx, target, TOOL_SEARCH_NAME, { tool_names: ['document_render'] })
      expect(result.isError ? undefined : result.value).toMatchObject({
        matches: [{ name: 'document_render', status: expected }],
      })
    }
    await status(agent, 'not_found')
    office.set(agent, ['document_render'])
    expect(await offered(ctx, agent)).toContain('document_render')
    await status(agent, 'already_loaded')
    await status(other, 'not_found')
    office.set(agent, [])
    const activation = await execute(ctx, agent, DEFER_EXECUTE_TOOL_NAME, { toolName: 'document_render' })
    expect(activation.isError ? undefined : activation.value).toMatchObject({ status: 'not_found' })
    await status(agent, 'not_found')
  })

  it('keeps the current standard preset tools active and honors an explicit defer', async () => {
    for (const custom of [false, true]) {
      const { ctx } = await harness(custom ? { defer: ['workflow'] } : {})
      ctx.tools.register(fixture('cordis_inspect', 'Inspect services'))
      ctx.tools.register(fixture('workflow', 'Use a workflow'))
      const agent = await createAgent(ctx, 'standard')
      const tools = await offered(ctx, agent)
      expect(tools).toContain('cordis_inspect')
      expect(tools.includes('workflow')).toBe(!custom)
    }
  })
})

describe('agent discovery restrictions', () => {
  it('exposes only the delegated Mnemon tools on the first step and restores discovery after release', async () => {
    const { ctx } = await harness({ defer: ['Defer(*)'] })
    const allow = ['mnemon_memory_bodies', 'mnemon_memory_body_create', 'mnemon_remember', 'mnemon_subagent_result']
    for (const name of [...allow, 'mnemon_forget']) ctx.tools.register(fixture(name, name))
    const parent = await createAgent(ctx, 'parent')
    const agent = await createAgent(ctx, 'worker')
    const release = agent.ctx.tools.restrict({ allow })
    const step = ToolStep.capture(ctx.tools, agent)
    const assembly = await ctx.systemPrompt.assemble({ scope: agent, toolStep: step })
    expect(assembly.tools.map(tool => tool.name).sort()).toEqual([...allow].sort())
    expect(assembly.contexts.find(item => item.name === 'lazy-tools:catalog')?.text ?? '').toBe('')
    for (const name of allow) expect((await execute(ctx, agent, name, {})).isError).toBe(false)
    for (const name of [TOOL_SEARCH_NAME, DEFER_EXECUTE_TOOL_NAME, 'mnemon_forget']) {
      expect(ctx.tools.get(name, agent)).toBeUndefined()
    }
    expect(await offered(ctx, parent)).toContain(TOOL_SEARCH_NAME)
    expect(await offered(ctx, parent)).not.toContain('mnemon_remember')
    release()
    expect(await offered(ctx, agent)).toContain(TOOL_SEARCH_NAME)
    expect(await offered(ctx, agent)).not.toContain('mnemon_remember')
  })

  it('honors a discovery deny without dropping unrelated restrictions or scoped tools', async () => {
    const { ctx } = await harness({ defer: ['Defer(*)'] })
    ctx.tools.register(fixture('allowed', 'allowed'))
    ctx.tools.register(fixture('blocked', 'blocked'))
    const agent = await createAgent(ctx, 'partial')
    agent.ctx.tools.register(fixture('local', 'local'))
    agent.ctx.tools.restrict({ deny: ['blocked', TOOL_SEARCH_NAME] })
    expect(await offered(ctx, agent)).toEqual([DEFER_EXECUTE_TOOL_NAME, 'allowed', 'local'].sort())
  })
})
