/**
 * Tests that a configuration edit takes effect on a running plugin.
 *
 * This is the behavior the settings page depends on and the one that is easiest
 * to get wrong. The fields edited here are `.volatile()`, which the
 * Loader applies by swapping values into the references `apply` already holds —
 * it does NOT remount the plugin. So a plugin that snapshots its config at
 * install keeps running the startup configuration forever, and a save on the
 * settings page silently does nothing until the next restart.
 *
 * These tests pin the other half of that contract: `apply` re-reads through the
 * volatile references, so a save re-ranks the live agents and the next request
 * sees the new patterns.
 *
 * The save is simulated the way the Loader performs it: re-resolve the schema,
 * write the new values into the references the running plugin already holds, and
 * emit `loader/volatile-update`. That is deliberately *not* `fiber.update()`,
 * which restarts the plugin — a restart would mask a plugin that snapshotted its
 * config, which is exactly the bug these cases exist to catch.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Fiber } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createUserMessage, LlmAdapter, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { SessionId, type SessionEvent } from '@deepseek-ai/dsh-session'
import type { ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineContentToolFixture, executeTool } from './fixture-tools.ts'
import * as LazyTools from '../src/index.ts'
import * as AutoTune from '../src/autotune.ts'
import { type Config } from '../src/index.ts'
import { readProjectOverride, writeProjectOverride } from '../src/project-config.ts'


/**
 * The write symbol a volatile reference exposes; `Symbol.for` reaches the same
 * entry `@deepseek-ai/cosmokit` uses, which this package does not depend on.
 */
const VOLATILE_WRITE = Symbol.for('cosmokit.volatile.write')

/** Contexts torn down after each case, so no listener leaks between tests. */
const contexts: Context[] = []
const tempDirs: string[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

/** Register a fixture tool with a trivial executor. */
function fixture(name: string, description: string) {
  return defineContentToolFixture({
    name,
    description,
    parameters: {},
    async execute() {
      return [{ type: 'text', text: `ran:${name}` }]
    },
  })
}

/**
 * Commit a configuration edit the way a settings-page save does.
 *
 * Mirrors `cordis-plugin-loader`'s volatile commit: validate the new config,
 * copy each changed field into the reference the running plugin holds (no
 * remount), then emit `loader/volatile-update` to the owning fiber.
 * @param ctx - the context whose plugin is being edited.
 * @param plugin - the plugin's fiber, whose live config holds the references.
 * @param next - the new raw configuration.
 */
function settingsSave(ctx: Context, plugin: Fiber, next: Config): void {
  const candidate = (LazyTools.Config as unknown as {
    '~standard': { validate(value: unknown): { value: LiveRefs } }
  })['~standard'].validate(next).value
  const refs = ((plugin as any)._effectiveConfig ?? plugin.config) as unknown as LiveRefs
  for (const [key, ref] of Object.entries(refs)) {
    const source = candidate[key as keyof LiveRefs]
    if (typeof source?.get !== 'function') continue
    ;(ref as Record<symbol, (value: unknown) => void>)[VOLATILE_WRITE](source.get())
  }
  ctx.fiber.ctx.emit(ctx.fiber, 'loader/volatile-update', [])
}

/** The live config references, as the plugin's `apply` receives them. */
type LiveRefs = Record<string, { get(): unknown; [VOLATILE_WRITE](value: unknown): void }>

/**
 * Mount the plugin over a live agent loop.
 * @param config - the plugin's initial configuration.
 * @param project - optional home and working directory for a saved project ranking.
 * @returns the context, the plugin's fiber, and a factory for live agents.
 */
async function harness(config: Config, project?: { home: string; cwd: string }, prepare?: (ctx: Context) => void) {
  const ctx = new Context()
  contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(AgentLoop, {})
  if (project !== undefined) ctx.provide('profileContext', { home: project.home })
  prepare?.(ctx)
  const plugin = await ctx.plugin(LazyTools, config)
  return {
    ctx,
    plugin,
    createAgent: () => ctx.agentLoop.create(
      SessionId('live'),
      { provider: 'mock', model: 'mock' },
      project === undefined ? undefined : { cwd: project.cwd },
    ),
  }
}

/** Tool names the model would actually be offered on the next request. */
async function offered(ctx: Context, agent: Agent): Promise<string[]> {
  const assembly = await ctx.systemPrompt.assemble({ scope: agent })
  return assembly.tools.map((schema) => schema.name).sort()
}

/** Execute one tool call, for exercising the guard. */
async function execute(ctx: Context, agent: Agent, name: string): Promise<ToolExecutionResult> {
  return await executeTool(ctx, agent, name)
}

describe('live configuration edits', () => {
  it('resumes pending classification after a failed foreground request', async () => {
    const { ctx, createAgent } = await harness({ autoTune: false, autoClassify: true })
    let classified = 0
    ctx.llm.registerAdapter(['mock'], new class extends LlmAdapter {
      async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
        if (options.purpose !== 'lazy-tools-classify') {
          ctx.tools.register(fixture('during_failure', 'Search the media catalog'))
          await new Promise(resolve => setTimeout(resolve, 200))
          throw new Error('interrupted request')
        }
        classified++
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'block-end', index: 0, block: { type: 'text', text: '{"0":"media/search"}' } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      }
    }())
    const agent = await createAgent()
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Start' }] }))
    await agent.whenIdle()
    expect(classified).toBe(0)
    await vi.waitFor(() => expect(classified).toBe(1))
  })

  it('serves settings without a completed turn and rejects old or unscoped actions', async () => {
    const handle = vi.fn()
    const settings = { writable: true, configure: () => () => {} }
    const { ctx, plugin, createAgent } = await harness({
      autoTune: false, autoClassify: true, defer: ['Defer(*)'], noDefer: ['resident'],
      toolRoutes: [{ route: 'files/view', names: ['manual'] }],
    }, undefined, ctx => {
      ctx.provide('webServer', {} as never)
      ctx.provide('settings', settings)
      ctx.provide('connection', { rpc: { handle } } as never)
    })
    const handler = handle.mock.calls.find(([channel]) => channel === '/lazy-tools-classification')![1]
    const signal = new AbortController().signal
    const rpc = (endpoint: string, payload: unknown) => handler(endpoint, payload, signal, { principal: { kind: 'owner' } })
    for (const peer of [undefined, { principal: { kind: 'guest' } }]) {
      for (const endpoint of ['snapshot', 'refresh', 'retry', 'reclassify']) {
        expect(await handler(endpoint, {}, signal, peer)).toEqual({ ok: false, error: 'unavailable' })
      }
    }
    for (const name of ['read', 'manual', 'unknown_a', 'resident', 'denied']) ctx.tools.register(fixture(name, 'File lookup'))
    expect((await rpc('snapshot', {})).value.live).toBe(false)
    settings.writable = false
    expect(await rpc('refresh', {})).toEqual({ ok: false, error: 'unavailable' })
    settings.writable = true
    const agent = await createAgent()
    agent.ctx.tools.restrict({ deny: ['denied'] })
    const before = await agent.session.readEvents()
    const { value } = await rpc('refresh', {})
    expect(value.tools).toHaveLength(4)
    expect(value.tools).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'read', source: 'builtin' }),
      expect.objectContaining({ name: 'manual', source: 'manual', route: 'files/view' }),
      expect.objectContaining({ name: 'unknown_a', source: 'local', phase: 'pending' }),
      expect.objectContaining({ name: 'resident', load: 'resident' }),
    ]))
    expect(value.progress.pending).toBe(1)
    expect(JSON.stringify(value)).not.toContain('denied')
    expect((await rpc('current', { sessionId: agent.id })).ok).toBe(false)
    expect((await rpc('retry', {})).ok).toBe(false)
    expect((await rpc('reclassify', { revision: 'old' })).ok).toBe(false)
    expect(await agent.session.readEvents()).toEqual(before)
    settingsSave(ctx, plugin, { autoTune: false, autoClassify: false })
    const disabled = (await rpc('snapshot', {})).value
    expect(disabled.enabled).toBe(false)
    expect(await rpc('reclassify', { revision: disabled.revision })).toEqual({ ok: false, error: 'unavailable' })
  })

  it('uses a sessionless definition-only classifier, immediately falling back while pending', async () => {
    const home = await mkdtemp(join(tmpdir(), 'lazy-routing-'))
    tempDirs.push(home)
    const { ctx, plugin, createAgent } = await harness({ autoTune: false }, { home, cwd: home })
    const requests: GenerateOptions[] = []
    const reply = Promise.withResolvers<void>()
    ctx.llm.registerAdapter(['mock'], new class extends LlmAdapter {
      async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
        requests.push(options)
        await reply.promise
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'block-end', index: 0, block: { type: 'text', text: '{"0":"data/metrics"}' } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      }
    }())
    const agent = await createAgent()
    const before = await agent.session.readEvents()
    const browse = async (group: string) => {
      const result = await executeTool(ctx, agent, 'tool_search', { group })
      return result.isError ? undefined : result.value
    }
    ctx.tools.register(fixture('unknown_a', 'Report daily attendance.'))
    expect(await browse('data')).toMatchObject({ matches: [{ name: 'unknown_a' }] })
    expect(requests).toHaveLength(0)
    settingsSave(ctx, plugin, { autoTune: false, autoClassify: true })
    await vi.waitFor(() => expect(requests).toHaveLength(1))
    expect(requests[0].purpose).toBe('lazy-tools-classify')
    expect(requests[0].sessionId).toBeUndefined()
    expect(requests[0].tools).toEqual([])
    expect(requests[0].messages).toHaveLength(1)
    const prompt = JSON.stringify(requests[0].messages)
    expect(prompt).toContain('Report daily attendance')
    expect(prompt).not.toContain(home)
    expect(await browse('data/metrics')).toMatchObject({ matches: [] })
    reply.resolve()
    await vi.waitFor(async () => expect(await browse('data/metrics')).toMatchObject({
      matches: [{ name: 'unknown_a', status: 'deferred' }],
    }))
    expect(await agent.session.readEvents()).toEqual(before)
    expect(ctx.agents.list()).toHaveLength(1)
    expect(await offered(ctx, agent)).not.toContain('unknown_a')
    settingsSave(ctx, plugin, { autoTune: false, autoClassify: false })
    expect(await browse('data/metrics')).toMatchObject({ matches: [] })
  })

  it('starts from the shipped preset: a coding core stays callable', async () => {
    const { ctx, createAgent } = await harness({})
    for (const name of ['read', 'write', 'bash', 'glob', 'mcp_probe']) ctx.tools.register(fixture(name, name))
    const agent = await createAgent()
    const names = await offered(ctx, agent)
    // The preset's callable core.
    for (const name of ['read', 'write', 'bash', 'glob']) expect(names).toContain(name)
    // The long tail — anything the preset does not name — is withheld until the
    // model asks for it with tool_search.
    expect(names).not.toContain('mcp_probe')
  })

  it('applies a defer edit made while the plugin is running', async () => {
    const { ctx, plugin, createAgent } = await harness({ defer: ['web_search'] })
    for (const name of ['web_search', 'glob']) ctx.tools.register(fixture(name, name))
    const agent = await createAgent()
    expect(await offered(ctx, agent)).not.toContain('web_search')

    settingsSave(ctx, plugin, { defer: ['glob'] })

    const names = await offered(ctx, agent)
    expect(names).not.toContain('glob')
    expect(names).toContain('web_search')
  })

  it('re-ranks live agents without waiting for a registry change', async () => {
    const { ctx, plugin, createAgent } = await harness({ defer: ['glob'] })
    ctx.tools.register(fixture('glob', 'Find files'))
    ctx.tools.register(fixture('read', 'Read a file'))
    const agent = await createAgent()
    // The guard consults the same catalog the assembly is filtered against, so
    // it proves the re-rank landed without assembling again.
    const blocked = await execute(ctx, agent, 'glob')
    expect(JSON.stringify(blocked)).toContain('deferred')

    settingsSave(ctx, plugin, { defer: ['read'] })

    const stillBlocked = await execute(ctx, agent, 'glob')
    expect(JSON.stringify(stillBlocked)).not.toContain('deferred')
    const nowBlocked = await execute(ctx, agent, 'read')
    expect(JSON.stringify(nowBlocked)).toContain('deferred')
  })

  it('turns deferring off entirely through a live edit', async () => {
    const { ctx, plugin, createAgent } = await harness({ defer: ['glob'] })
    ctx.tools.register(fixture('glob', 'Find files'))
    const agent = await createAgent()
    expect(await offered(ctx, agent)).not.toContain('glob')

    // "Off" is an empty list rather than a separate switch: it is exactly the
    // edit the "Deferred tools" box makes when the operator clears it.
    settingsSave(ctx, plugin, { defer: [] })
    expect(await offered(ctx, agent)).toContain('glob')
  })

  it('honors an explicit empty defer list over the shipped preset', async () => {
    const { ctx, createAgent } = await harness({ defer: [] })
    for (const name of ['glob', 'mcp_probe']) ctx.tools.register(fixture(name, name))
    const agent = await createAgent()
    const names = await offered(ctx, agent)
    // Naming `defer` replaces the preset, so `defer: []` means "defer nothing".
    expect(names).toContain('glob')
    expect(names).toContain('mcp_probe')
  })

  it('switches a live agent between global rules and a saved project ranking', async () => {
    const home = await mkdtemp(join(tmpdir(), 'lazy-tools-live-'))
    tempDirs.push(home)
    const cwd = join(home, 'project')
    const saved = { defer: ['glob', 'write'], noDefer: ['read'], tunedAt: Date.now() }
    await writeProjectOverride(cwd, saved, home)
    const globalRules = { defer: ['read', 'write'], noDefer: ['glob'] }
    const { ctx, plugin, createAgent } = await harness({ ...globalRules, autoTune: false }, { home, cwd })
    ctx.tools.register(fixture('glob', 'Find files'))
    ctx.tools.register(fixture('read', 'Read a file'))
    ctx.tools.register(fixture('write', 'Write a file'))
    const agent = await createAgent()
    const visible = async () => (await offered(ctx, agent)).filter(name => name === 'glob' || name === 'read')

    expect(await visible()).toEqual(['glob'])
    settingsSave(ctx, plugin, { ...globalRules, autoTune: true })
    expect(await visible()).toEqual(['read'])
    const loaded = await executeTool(ctx, agent, 'tool_search', { tool_names: ['write'] })
    expect(loaded).toMatchObject({ isError: false, value: { matches: [{ name: 'write', status: 'loaded' }] } })
    settingsSave(ctx, plugin, { ...globalRules, autoTune: true, autoTuneTopN: 3 })
    expect(await offered(ctx, agent)).toContain('write')
    settingsSave(ctx, plugin, { ...globalRules, autoTune: false })
    expect(await visible()).toEqual(['glob'])
    expect(await offered(ctx, agent)).not.toContain('write')
    expect(await readProjectOverride(cwd, home)).toEqual(saved)
  })

  it('discards a pending scan when auto-tuning is switched off and scans again when re-enabled', async () => {
    const home = await mkdtemp(join(tmpdir(), 'lazy-tools-scan-'))
    tempDirs.push(home)
    const cwd = join(home, 'project')
    const saved = { defer: ['read'], noDefer: ['glob'], tunedAt: 1 }
    await writeProjectOverride(cwd, saved, home)
    const started = Promise.withResolvers<void>()
    const resumeScan = Promise.withResolvers<void>()
    const events: SessionEvent[] = [{
      type: 'tool/call', seq: 0, time: Date.now(),
      data: { turn: 1, step: 1, callId: 'first-read', name: 'read', arguments: '{}' },
    }]
    const tune = vi.spyOn(AutoTune, 'autoTune')
    try {
      const settings = { autoTuneMinSamples: 1 }
      const { ctx, plugin, createAgent } = await harness(settings, { home, cwd }, context => {
        context.provide('sessionQuery', {
          async listSessions() {
            started.resolve()
            await resumeScan.promise
            return [{ header: { cwd, id: 'fixture' } }]
          },
          async readSession() { return { events } },
        } as unknown as Context['sessionQuery'])
      })
      await createAgent()
      await started.promise
      settingsSave(ctx, plugin, { ...settings, autoTune: false })
      resumeScan.resolve()
      await tune.mock.results[0].value
      expect(await readProjectOverride(cwd, home)).toEqual(saved)

      settingsSave(ctx, plugin, { ...settings, autoTune: true })
      expect(tune).toHaveBeenCalledTimes(2)
      await tune.mock.results[1].value
      expect(await readProjectOverride(cwd, home)).toMatchObject({ noDefer: ['read'], sampleCalls: 1 })
    } finally {
      resumeScan.resolve()
      tune.mockRestore()
    }
  })

it('round-trips a save through the settings plane into the model-facing list', async () => {
    const { ctx, plugin, createAgent } = await harness({ defer: ['Defer(*)'], noDefer: ['bash'] })
    for (const name of ['bash', 'glob', 'web_fetch', 'mcp_probe']) ctx.tools.register(fixture(name, name))
    const agent = await createAgent()

    const before = await offered(ctx, agent)
    expect(before).toContain('bash')
    expect(before).not.toContain('glob')

    // Operator edits the "Always-callable tools" box to add glob + web_fetch.
    settingsSave(ctx, plugin, { defer: ['Defer(*)'], noDefer: ['bash', 'glob', 'web_fetch'] })

    const after = await offered(ctx, agent)
    expect(after).toContain('glob')
    expect(after).toContain('web_fetch')
    expect(after).not.toContain('mcp_probe')
  })

  it('round-trips clearing the defer list through the settings plane', async () => {
    const { ctx, plugin, createAgent } = await harness({ defer: ['Defer(*)'] })
    for (const name of ['bash', 'mcp_probe']) ctx.tools.register(fixture(name, name))
    const agent = await createAgent()
    expect(await offered(ctx, agent)).not.toContain('mcp_probe')

    // Clearing the box stages a clear of the key, which re-inherits the shipped
    // preset; writing an explicit empty list is the other way to stop deferring.
    settingsSave(ctx, plugin, { defer: [] })
    expect(await offered(ctx, agent)).toContain('mcp_probe')
  })
})
