/**
 * Shared test fixtures and DSH tool execution helpers.
 */

import { defineTool, type ToolDefinition, type ToolExecutionResult, type ToolBatchResult } from '@deepseek-ai/dsh-tools'
import type { ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import { ToolCallId, type JsonValue, type ContentBlock } from '@deepseek-ai/dsh-llm'
import type { Context } from '@deepseek-ai/cordis'
import { PtcRuntime, type PtcRunRequest, type PtcRunSpec, type PtcRunResult } from '@deepseek-ai/dsh-ptc-runtime'
import type { Agent } from '@deepseek-ai/dsh-agent'

export interface ContentToolFixtureOptions {
  name: string
  description: string
  parameters?: Record<string, unknown>
  execute?: (args: any, exec?: any) => Promise<any> | any
}

/**
 * A real DSH tool definition backed by a test handler.
 */
export function defineContentToolFixture(options: ContentToolFixtureOptions): ToolDefinition {
  return defineTool({
    name: options.name,
    description: options.description,
    parameters: (options.parameters as any) ?? {},
    output: {
      schema: { type: 'json' },
      render: (_args, value) => {
        if (Array.isArray(value)) return value as ContentBlock[]
        return [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      if (options.execute) {
        const res = await options.execute(args, exec)
        return res ?? null
      }
      return [{ type: 'text', text: `ran:${options.name}` }]
    },
  })
}

let callOrdinal = 0

/** Execute a single tool call through the selected DSH registry. */
export async function executeTool(
  ctx: Context,
  agent: Agent,
  name: string,
  args: JsonValue = {},
  signal: AbortSignal = new AbortController().signal,
  toolStep?: ToolStep,
): Promise<ToolExecutionResult> {
  callOrdinal += 1
  const batch = await ctx.tools.execute({
    calls: [{
      id: ToolCallId(`lazy-tools-fixture-${callOrdinal}-${name}`),
      name,
      arguments: args,
    }],
    agent,
    signal,
    toolStep,
  })
  return batch.results[0].result
}

/**
 * Execute multiple tool calls in batch mode.
 */
export async function executeBatch(
  ctx: Context,
  agent: Agent,
  calls: Array<{ name: string; args?: Record<string, unknown> }>,
  signal: AbortSignal = new AbortController().signal,
): Promise<ToolBatchResult> {
  callOrdinal += 1
  return await ctx.tools.execute({
    calls: calls.map((c, idx) => ({
      id: ToolCallId(`lazy-tools-batch-${callOrdinal}-${idx}`),
      name: c.name,
      arguments: c.args ?? {},
    })),
    agent,
    signal,
  })
}

/** Minimal runtime for exercising the real PTC registry without executing code. */
export class TestPtcRuntime extends PtcRuntime {
  readonly language = 'typescript'
  readonly isolation = 'test'
  behavior: (request: PtcRunSpec) => Promise<PtcRunResult> = async () => ({ output: [] })

  resolve(request: PtcRunRequest): PtcRunSpec {
    return { ...request, cwd: request.cwd ?? process.cwd(), timeoutMs: request.timeoutMs ?? 60_000 }
  }

  run(spec: PtcRunSpec): Promise<PtcRunResult> {
    return this.behavior(spec)
  }
}
