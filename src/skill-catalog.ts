import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Context } from '@deepseek-ai/cordis'
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'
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
  let candidates: readonly Entry[] = []
  const search = defineTool({
    name: SEARCH,
    host: 'independent',
    description: 'Find skills omitted from the compact session catalog. Search by keyword or exact name, then use skill with the exact name to load instructions.',
    parameters: { query: { type: 'string', required: true } },
    output: { schema: { type: 'string' }, render: (_args, text) => [{ type: 'text', text }] },
    async execute({ query }) {
      const byName = new Map(candidates.map(entry => [entry.name, entry]))
      const exact = byName.get(query.trim().toLowerCase())
      const matches = exact ? [brief(exact)] : searchSchemas(query, candidates, 5).map(name => brief(byName.get(name)!))
      return matches.length === 0
        ? 'No matching skills found in the compact catalog index.'
        : matches.map(entry => `- ${escape(entry.name)}: ${escape(entry.description)}`).join('\n')
    },
  })
  const unregister = agent.ctx.tools.register(search)
  const stop = agent.ctx.on('agent/pre-step', async ({ agent: current, signal }, next) => {
    if (current !== agent) return next()
    candidates = []
    const decision = await next()
    if (decision.kind === 'reject' || signal.aborted) return decision
    const index = decision.messages.findIndex(message => catalogSource(message) !== undefined)
    const source = index < 0 ? undefined : catalogSource(decision.messages[index])
    if (!source || source.incomplete || source.lazyToolsPreview || source.entries.length === 0) return decision
    const entries = source.entries.slice(0, limit).map(brief)
    if (entries.length === source.entries.length
      && entries.every((entry, i) => entry.description === source.entries[i].description)) return decision

    try {
      const { definitions } = readCatalog(ctx.tools, agent)
      if (!definitions.includes(search) || !definitions.some(tool => tool.name === 'skill')) return decision
      const events = await agent.session.readEvents()
      signal.throwIfAborted()
      const visible = new Set(agent.session.surface.nodes)
      const previous = events.findLast(event => event.type === 'user/message'
        && visible.has(event.seq) && catalogSource(event.data) !== undefined)
      const previousSource = previous?.type === 'user/message' ? catalogSource(previous.data) : undefined
      candidates = source.entries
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
      candidates = []
      ctx.logger.warn(`lazy-tools: could not compact the skill catalog (${String(error)})`)
      return decision
    }
  }, { prepend: true })
  return () => {
    stop()
    unregister()
  }
}
