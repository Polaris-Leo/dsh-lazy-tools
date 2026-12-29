import { runInNewContext } from 'node:vm'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Fiber } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies, provideWorkingDirectoryFixture } from '@deepseek-ai/dsh-agent-loop-testkit'
import { SessionId, type JsonValue } from '@deepseek-ai/dsh-session'
import { ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import { PtcInspectableValue } from '@deepseek-ai/dsh-ptc-runtime'
import { RUN_CODE_NAME } from '@deepseek-ai/dsh-tools'
import { defineContentToolFixture, executeTool, TestPtcRuntime } from './fixture-tools.ts'
import * as LazyTools from '../src/index.ts'
import { DEFER_EXECUTE_TOOL_NAME, TOOL_SEARCH_NAME, type Config } from '../src/index.ts'
import { filterToolsSdkText } from '../src/ptc-filter.ts'

const contexts: Context[] = []
const signal = new AbortController().signal

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

function fixture(name: string, description: string) {
  return defineContentToolFixture({
    name,
    description,
    parameters: {
      input: { type: 'string', description: 'test input' },
    },
    async execute(args) {
      return [{ type: 'text', text: `ran:${name}:${JSON.stringify(args)}` }]
    },
  })
}

async function harness(config: Config = {}): Promise<{ ctx: Context; plugin: Fiber; runtime: TestPtcRuntime }> {
  const ctx = new Context()
  contexts.push(ctx)
  provideWorkingDirectoryFixture(ctx)
  await ctx.plugin(TestPtcRuntime)
  await mountAgentLoopTestDependencies(ctx, { tools: { mode: 'ptc' } })
  await ctx.plugin(AgentLoop, {})
  const plugin = await ctx.plugin(LazyTools, config)
  return { ctx, plugin, runtime: ctx.ptcRuntime as TestPtcRuntime }
}

async function createAgent(ctx: Context, id: string): Promise<Agent> {
  return await ctx.agentLoop.create(SessionId(id), { provider: 'mock', model: 'mock' })
}

async function assemble(ctx: Context, agent: Agent) {
  return await ctx.systemPrompt.assemble({ scope: agent, toolStep: ToolStep.capture(ctx.tools, agent) })
}

async function runBinding(
  ctx: Context, runtime: TestPtcRuntime, agent: Agent, name: string, args: JsonValue,
  toolStep = ToolStep.capture(ctx.tools, agent),
) {
  runtime.behavior = async (spec) => {
    const output: Array<{ type: 'text'; text: string }> = []
    const bindings = spec.bindings?.find(({ global }) => global === 'tools')
    const tools = new Proxy(bindings?.functions ?? {}, {
      get(target, member, receiver) {
        const call = Reflect.get(target, member, receiver)
        if (call === undefined) throw new Error(`Missing binding ${String(member)}`)
        return call
      },
    })
    // Evaluate this test's fixed JavaScript fixture against the bindings
    // supplied by the real run_code dispatcher.
    await runInNewContext(`(async () => { ${spec.program} })()`, {
      tools,
      inspect(value: unknown) {
        const text = value instanceof PtcInspectableValue ? value.text : JSON.stringify(value)
        output.push({ type: 'text', text })
      },
    })
    return { output }
  }
  return await executeTool(ctx, agent, RUN_CODE_NAME, {
    code: `inspect(await tools[${JSON.stringify(name)}](${JSON.stringify(args)}))`,
    description: `Call fixture ${name}`,
  }, signal, toolStep)
}

describe('filterToolsSdkText unit tests', () => {
  it('returns untouched string if text is empty or deferred set is empty', () => {
    expect(filterToolsSdkText('', new Set(['bash']))).toBe('')
    expect(filterToolsSdkText('interface ToolArgsMap {}', new Set())).toBe('interface ToolArgsMap {}')
  })

  it('filters deferred tool from ToolArgsMap and ToolOutputMap while keeping active tools and comments', () => {
    const rawSdk = `
interface ToolArgsMap {
  /**
   * Run bash command
   */
  bash: {
    command: string;
  };
  /**
   * Search tools on demand
   */
  tool_search: {
    query: string;
  };
  /**
   * Deferred database query
   */
  db_query: {
    sql: string;
  };
}
interface ToolOutputMap {
  bash: {
    stdout: string;
  };
  tool_search: {
    matches: unknown[];
  };
  db_query: {
    rows: unknown[];
  };
}
type ToolName = keyof ToolOutputMap
`
    const filtered = filterToolsSdkText(rawSdk, new Set(['db_query']))

    expect(filtered).not.toContain('db_query')
    expect(filtered).not.toContain('Deferred database query')
    expect(filtered).toContain('bash:')
    expect(filtered).toContain('Run bash command')
    expect(filtered).toContain('tool_search:')
    expect(filtered).toContain('type ToolName = keyof ToolOutputMap')
  })

  it('handles quoted tool identifiers correctly', () => {
    const rawSdk = `
interface ToolArgsMap {
  'custom-tool-1': {
    foo: string;
  };
  'custom-tool-2': {
    bar: string;
  };
}
interface ToolOutputMap {
  'custom-tool-1': {
    ok: boolean;
  };
  'custom-tool-2': {
    ok: boolean;
  };
}
`
    const filtered = filterToolsSdkText(rawSdk, new Set(['custom-tool-1']))
    expect(filtered).not.toContain('custom-tool-1')
    expect(filtered).toContain("'custom-tool-2': {")
  })

  it('handles folded ToolOutputMap from dsh-ptc-sdk-slim', () => {
    const rawSdk = `
interface ToolArgsMap {
  bash: {
    cmd: string;
  };
  slow_fetch: {
    url: string;
  };
}
type ToolOutputMap = { [K in keyof ToolArgsMap]: unknown };
type ToolName = keyof ToolOutputMap
`
    const filtered = filterToolsSdkText(rawSdk, new Set(['slow_fetch']))
    expect(filtered).not.toContain('slow_fetch')
    expect(filtered).toContain('bash:')
    expect(filtered).toContain('type ToolOutputMap = { [K in keyof ToolArgsMap]: unknown };')
  })
})

describe('PTC mode integration in LazyTools', () => {
  it('hides deferred tools from tools:sdk in PTC mode while keeping active tools and run_code', async () => {
    const { ctx } = await harness({ defer: ['slow_tool'] })
    ctx.tools.register(fixture('fast_tool', 'Fast callable tool'))
    ctx.tools.register(fixture('slow_tool', 'Slow deferred tool'))

    const agent = await createAgent(ctx, 'ptc-agent-1')

    const assembly = await assemble(ctx, agent)

    // In PTC mode, assembly.tools only contains run_code
    expect(assembly.tools.map((t) => t.name)).toEqual([RUN_CODE_NAME])

    // tools:sdk section is present and filtered
    const sdkSection = assembly.sections.find((s) => s.name === 'tools:sdk')
    expect(sdkSection).toBeDefined()
    expect(sdkSection?.text).toContain('fast_tool')
    expect(sdkSection?.text).toContain(TOOL_SEARCH_NAME)
    expect(sdkSection?.text).toContain(DEFER_EXECUTE_TOOL_NAME)
    expect(sdkSection?.text).not.toContain('slow_tool')
  })

  it('denies direct nested calls to deferred tools before activation, and allows after activation', async () => {
    const { ctx, runtime } = await harness({ defer: ['deferred_op'] })
    ctx.tools.register(fixture('active_op', 'Directly active operation'))
    ctx.tools.register(fixture('deferred_op', 'Deferred operation'))

    const agent = await createAgent(ctx, 'ptc-agent-2')

    // Initial assemble: deferred_op is withheld
    const firstStep = ToolStep.capture(ctx.tools, agent)
    const firstAssembly = await ctx.systemPrompt.assemble({ scope: agent, toolStep: firstStep })
    const sdk1 = firstAssembly.sections.find((s) => s.name === 'tools:sdk')?.text
    expect(sdk1).not.toContain('deferred_op')
    expect(sdk1).toContain('active_op')
    expect(firstAssembly.contexts.find((s) => s.name === 'lazy-tools:catalog')?.text).toContain('deferred_op: "Deferred operation"')

    const listed = await runBinding(ctx, runtime, agent, TOOL_SEARCH_NAME, { list: true }, firstStep)
    expect(listed.isError).toBe(false)
    expect(listed.content).toEqual([expect.objectContaining({ text: expect.stringContaining('deferred_op: deferred') })])

    // Sub-dispatch inside run_code to deferred_op is blocked with hint
    const blocked = await runBinding(ctx, runtime, agent, 'deferred_op', { input: 'test' }, firstStep)
    expect(blocked.isError).toBe(true)
    if (!blocked.isError) throw new Error('expected blocked execution')
    expect(blocked.error.message).toContain('Missing binding deferred_op')

    const activated = await runBinding(ctx, runtime, agent, TOOL_SEARCH_NAME, { queries: ['deferred operation'] }, firstStep)
    expect(activated.isError).toBe(false)
    expect(activated.content).toEqual([expect.objectContaining({ text: expect.stringContaining('deferred_op') })])

    const sameStep = await runBinding(ctx, runtime, agent, 'deferred_op', { input: 'test' }, firstStep)
    expect(sameStep.isError).toBe(true)

    // The next model step captures the activated binding.
    const secondAssembly = await assemble(ctx, agent)
    const sdk2 = secondAssembly.sections.find((s) => s.name === 'tools:sdk')?.text
    expect(sdk2).toContain('deferred_op')

    // Subsequent sub-dispatch is permitted
    const success = await runBinding(ctx, runtime, agent, 'deferred_op', { input: 'hello' })
    expect(success.isError).toBe(false)
    expect(success.content).toEqual([{ type: 'text', text: 'ran:deferred_op:{"input":"hello"}' }])
  })

  it('unloads an idle binding but allows a fresh exact activation on the next step', async () => {
    const { ctx, runtime } = await harness({ defer: ['review'] })
    ctx.tools.register(fixture('review', 'Review a change'))
    const agent = await createAgent(ctx, 'ptc-expiry')
    const activate = () => runBinding(ctx, runtime, agent, DEFER_EXECUTE_TOOL_NAME, { toolName: 'review' })
    expect((await activate()).isError).toBe(false)
    expect((await runBinding(ctx, runtime, agent, 'review', {})).isError).toBe(false)
    agent.session.append('turn/start', { turn: 2 })
    const expired = ToolStep.capture(ctx.tools, agent)
    expect((await runBinding(ctx, runtime, agent, 'review', {}, expired)).isError).toBe(true)
    expect((await activate()).isError).toBe(false)
    expect((await runBinding(ctx, runtime, agent, 'review', {}, expired)).isError).toBe(true)
    expect((await runBinding(ctx, runtime, agent, 'review', {})).isError).toBe(false)
  })

  it('re-ranks correctly when new tools are added dynamically to the registry in PTC mode', async () => {
    const { ctx, runtime } = await harness({ defer: ['Defer(late_*)'] })
    ctx.tools.register(fixture('base_tool', 'Base tool'))

    const agent = await createAgent(ctx, 'ptc-agent-3')

    // Dynamically register late_fetch tool
    ctx.tools.register(fixture('late_fetch', 'Dynamically registered tool matching defer pattern'))

    const assembly = await assemble(ctx, agent)
    const sdk = assembly.sections.find((s) => s.name === 'tools:sdk')?.text
    expect(sdk).toContain('base_tool')
    expect(sdk).not.toContain('late_fetch')

    const blocked = await runBinding(ctx, runtime, agent, 'late_fetch', { input: 'ping' })
    expect(blocked.isError).toBe(true)
    if (!blocked.isError) throw new Error('expected blocked execution')
    expect(blocked.error.message).toContain('late_fetch')
  })
})

it('keeps restricted worker bindings callable in PTC without discovery', async () => {
  const { ctx, runtime } = await harness({ defer: ['Defer(*)'] })
  ctx.tools.register(fixture('mnemon_remember', 'remember'))
  ctx.tools.register(fixture('mnemon_forget', 'forget'))
  const agent = await createAgent(ctx, 'restricted-ptc')
  agent.ctx.tools.restrict({ allow: ['mnemon_remember'] })
  const sdk = (await assemble(ctx, agent)).sections.find(s => s.name === 'tools:sdk')?.text
  expect(sdk).toContain('mnemon_remember')
  for (const name of [TOOL_SEARCH_NAME, DEFER_EXECUTE_TOOL_NAME, 'mnemon_forget']) expect(sdk).not.toContain(name)
  expect((await runBinding(ctx, runtime, agent, 'mnemon_remember', { input: 'sample' })).isError).toBe(false)
})
