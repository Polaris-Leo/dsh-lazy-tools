import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Context } from '@deepseek-ai/cordis'
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import { readCatalog } from './dsh-registry.ts'
import { searchSchemas } from './search.ts'

const SEARCH = 'skill_search'
const DESCRIPTION_LIMIT = 120

interface Entry {
  readonly name: string
  readonly description: string
}

interface CatalogSource {
  readonly kind: 'skill-catalog'
  readonly form: 'catalog'
  readonly entries: readonly Entry[]
  readonly incomplete?: true
  /** DSH marks full replacement catalogs with update, including empty replacements. */
  readonly update?: true
  readonly lazyToolsPreview?: true
}

/** Read the model-facing catalog produced by DSH's scoped skill loader. */
function catalogSource(message: UserMessage): CatalogSource | undefined {
  const source = message.source as unknown as Partial<CatalogSource>
  if (source.kind !== 'skill-catalog' || source.form !== 'catalog' || !Array.isArray(source.entries)) return
  if (source.entries.some(entry => typeof entry?.name !== 'string' || typeof entry.description !== 'string')) return
  return source as CatalogSource
}

function brief({ name, description }: Entry): Entry {
  const characters = [...description]
  return { name, description: characters.length <= DESCRIPTION_LIMIT
    ? description
    : `${characters.slice(0, DESCRIPTION_LIMIT - 1).join('')}…` }
}

function escape(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

/** Project one DSH catalog at admission while retaining the full authorized search index in memory. */
export function installSkillCatalog(ctx: Context, agent: Agent, limit: number): () => void {
  interface SearchIndex {
    readonly loader: ToolDefinition
    readonly entries: readonly Entry[]
  }

  const { session } = agent
  let latestIndex: SearchIndex | undefined
  let previewCache: { generation: number; source?: CatalogSource } | undefined
  const assemblySteps = new WeakMap<AbortSignal, ToolStep>()
  const stepIndexes = new WeakMap<ToolStep, SearchIndex>()

  function currentLoader(): ToolDefinition | undefined {
    const { definitions } = readCatalog(ctx.tools, agent)
    return definitions.includes(search) ? definitions.find(tool => tool.name === 'skill') : undefined
  }

  async function visibleCatalog(signal: AbortSignal): Promise<CatalogSource | undefined> {
    const generation = session.surface.replaceGeneration
    if (previewCache?.generation === generation) return previewCache.source
    const end = session.seq
    const events = await session.readEvents()
    signal.throwIfAborted()
    if (session.seq !== end || session.surface.replaceGeneration !== generation) {
      throw new Error('the session surface changed during catalog discovery')
    }
    const visible = new Set(session.surface.nodes)
    const previous = events.findLast(event => event.type === 'user/message'
      && visible.has(event.seq) && catalogSource(event.data) !== undefined)
    const source = previous?.type === 'user/message' ? catalogSource(previous.data) : undefined
    previewCache = { generation, source }
    return source
  }

  const search = defineTool({
    name: SEARCH,
    host: 'independent',
    description: 'Find skills omitted from the compact session catalog. Search by keyword or exact name, then use skill with the exact name to load instructions.',
    parameters: { query: { type: 'string', required: true } },
    output: { schema: { type: 'string' }, render: (_args, text) => [{ type: 'text', text }] },
    async execute({ query }, { toolStep }) {
      const index = toolStep === undefined ? latestIndex : stepIndexes.get(toolStep)
      const candidates = index !== undefined && index.loader === currentLoader() ? index.entries : []
      const byName = new Map(candidates.map(entry => [entry.name, entry]))
      const name = query.trim()
      const normalized = name.toLowerCase()
      const exact = byName.get(name) ?? candidates.find(entry => entry.name.toLowerCase() === normalized)
      const matches = exact ? [brief(exact)] : searchSchemas(query, candidates, 5).map(name => brief(byName.get(name)!))
      return matches.length === 0
        ? 'No matching skills found in the compact catalog index.'
        : matches.map(entry => `- ${escape(entry.name)}: ${escape(entry.description)}`).join('\n')
    },
  })
  const unregister = agent.ctx.tools.register(search)
  const stopAssembly = agent.ctx.on('system-prompt/assemble', (_assembly, { agent: current, signal, toolStep }, next) => {
    if (current === agent && signal !== undefined && toolStep !== undefined) assemblySteps.set(signal, toolStep)
    return next()
  })
  const stopEvents = ctx.on('session/event', (subject, event) => {
    if (subject !== session || previewCache?.generation !== session.surface.replaceGeneration) return
    const source = event.type === 'user/message' ? catalogSource(event.data) : undefined
    if (source !== undefined) previewCache.source = source
  })
  const stop = agent.ctx.on('agent/pre-step', async ({ agent: current, signal }, next) => {
    if (current !== agent) return next()
    // AgentLoop captures ToolStep before this waterfall and admits one step at a
    // time. Each model call reads the index bound to its own captured ToolStep.
    const toolStep = assemblySteps.get(signal)
    assemblySteps.delete(signal)
    const retained = latestIndex
    const decision = await next()
    if (decision.kind === 'reject' || signal.aborted) return decision
    const index = decision.messages.findIndex(message => catalogSource(message) !== undefined)
    const source = index < 0 ? undefined : catalogSource(decision.messages[index])
    function useIndex(value: SearchIndex | undefined) {
      latestIndex = value
      if (toolStep !== undefined && value !== undefined) stepIndexes.set(toolStep, value)
    }

    try {
      const loader = currentLoader()
      if (loader === undefined || source?.incomplete || source?.entries.length === 0) {
        useIndex(undefined)
        return decision
      }
      if (!source || source.lazyToolsPreview) {
        useIndex(retained?.loader === loader ? retained : undefined)
        return decision
      }
      const entries = source.entries.slice(0, limit).map(brief)
      if (entries.length === source.entries.length
        && entries.every((entry, i) => entry.description === source.entries[i].description)) {
        useIndex({ loader, entries: source.entries })
        return decision
      }
      const previousSource = await visibleCatalog(signal)
      signal.throwIfAborted()
      if (currentLoader() !== loader) {
        useIndex(undefined)
        return decision
      }
      useIndex({ loader, entries: source.entries })
      const messages = [...decision.messages]
      // DSH proposes the full catalog again because the admitted metadata now
      // describes the preview. Admit a replacement only when the preview changes.
      if (previousSource?.lazyToolsPreview && previousSource.entries.length === entries.length
        && entries.every(({ name, description }, i) => previousSource.entries[i].name === name
          && previousSource.entries[i].description === description)) {
        messages.splice(index, 1)
        return { ...decision, messages }
      }
      const compact: CatalogSource = { ...source, lazyToolsPreview: true, entries }
      messages[index] = createUserMessage({
        source: compact as unknown as UserMessage['source'],
        content: [{ type: 'text', text: [
          '<system-reminder>',
          'This compact skill catalog replaces earlier available-skills lists. It shows only a preview of the current skills.',
          '<available_skills>',
          ...entries.map(entry => `- ${escape(entry.name)}: ${escape(entry.description)}`),
          '</available_skills>',
          'If the user names a skill, call `skill` with its exact name. If none of the shown skills match a specialized task, use `skill_search` to find additional skills, then load an applicable match with `skill` before acting.',
          'When the user invokes a skill directly and its <skill_content> is already provided, follow that content without loading it again.',
          '</system-reminder>',
        ].join('\n') }],
      })
      return { ...decision, messages }
    } catch (error: unknown) {
      if (signal.aborted) throw error
      useIndex(undefined)
      ctx.logger.warn(`lazy-tools: could not compact the skill catalog (${String(error)})`)
      return decision
    }
  }, { prepend: true })
  return () => {
    stop()
    stopEvents()
    stopAssembly()
    unregister()
  }
}
