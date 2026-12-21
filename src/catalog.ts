import type { ToolSchema } from '@deepseek-ai/dsh-llm'
import { searchSchemas } from './search.ts'

// A stable index includes activations so DSH does not append another full
// runtime snapshot on every activation. The current declarations decide readiness.
const PREVIEW_LIMIT = 480

export interface ToolRoute {
  route: string
  names: string[]
}

// Reviewed offline partition of the rc.4 standard preset by a tool-free DSH
// agent. These are hints, never a registry or a source of access permissions.
const standardRoutes: ToolRoute[] = [
  { route: 'jobs/manage', names: ['job_output', 'job_list', 'job_kill'] },
  { route: 'development/tooling', names: ['plugin_manager', 'cordis_inspect', 'skill'] },
  { route: 'files/search', names: ['glob', 'grep'] },
  { route: 'files/read', names: ['read', 'read_image'] },
  { route: 'files/edit', names: ['write', 'edit', 'apply_patch'] },
  { route: 'files/deliver', names: ['present'] },
  { route: 'communication/message', names: ['ask_user_question', 'send_message'] },
  { route: 'planning/plan', names: ['get_goal', 'create_goal', 'update_goal', 'todo_write'] },
  { route: 'planning/schedule', names: ['schedule_create', 'schedule_list', 'schedule_view', 'schedule_edit'] },
  { route: 'agents/orchestrate', names: ['workflow', 'list_agents', 'wait_agent'] },
  { route: 'agents/delegate', names: ['subagent', 'subagent_fork', 'list_subagent_models'] },
  { route: 'web/fetch', names: ['web_fetch'] },
  { route: 'other/execute', names: ['bash', 'cua_run_code'] },
]
const GROUPS = [
  ['agents', /\b(subagent|agent|agents|teammate)\b|子代理/],
  ['planning', /\b(goal|schedule|todo)\b|目标|定时/],
  ['files', /\b(file|files|directory|folder|document|glob|grep|path|pdf)\b|文件|文档/],
  ['jobs', /\b(job|jobs|task|tasks|schedule|workflow|terminal|process)\b|任务|定时/],
  ['communication', /\b(mail|email|message|chat|slack|channel|calendar|meeting)\b|邮件|消息|会议/],
  ['development', /\b(git|github|source code|repository|plugin|issue|api|runtime)\b|仓库|代码|插件/],
  ['media', /\b(image|audio|video|photo|picture|render)\b|图片|图像|音频|视频/],
  ['web', /\b(browser|web|url|page|website|http)\b|网页|网站/],
  ['data', /\b(query|table|database|sql|sheet|report|chart|dataset)\b|数据|表格|报表/],
] as const

export type RouteLookup = (tool: ToolSchema) => string

export const routeGroups = [...GROUPS.map(([name]) => name), 'other']

export function validRoute(route: unknown): route is string {
  return typeof route === 'string' && /^[a-z]+\/[a-z][a-z0-9_-]{0,23}$/.test(route)
    && routeGroups.includes(route.split('/')[0])
}

export function assignedRoutes(custom: readonly ToolRoute[] = []): ReadonlyMap<string, string> {
  const routes = new Map<string, string>()
  for (const { route, names } of [...standardRoutes, ...custom]) {
    if (!validRoute(route)) continue
    for (const name of names) routes.set(name, route)
  }
  return routes
}

export function localRoute(tool: ToolSchema): string {
  const text = (tool.name + ' ' + tool.description.slice(0, 160)).replaceAll('_', ' ').toLowerCase()
  const group = GROUPS.find(([, pattern]) => pattern.test(text))?.[0] ?? 'other'
  const action = /\b(list|search|find|lookup|query)\b|搜索|列出/.test(text) ? 'search'
    : /\b(create|write|delete|edit|update|remove)\b|写入|删除/.test(text) ? 'change' : 'general'
  return group + '/' + action
}

export function requiredInputs(tool: ToolSchema): string[] {
  const required = tool.parameters.required
  return Array.isArray(required) ? required.filter((key): key is string => typeof key === 'string') : []
}

export function brief(description: string, limit = 120): string {
  const characters: string[] = []
  let pendingSpace = false
  for (const character of description) {
    if (/\s/.test(character)) {
      pendingSpace = characters.length > 0
      continue
    }
    if (pendingSpace) characters.push(' ')
    characters.push(character)
    if (characters.length > limit) return characters.slice(0, limit - 1).join('') + '…'
    pendingSpace = false
  }
  return characters.join('') || '(no description)'
}

// Expand concepts only for tool retrieval. Keep skill ranking and exact activation independent.
const aliases = [
  [/文件名|哪些文件|匹配文件|\bfile ?names?\b|\bwhich\b.*\bfiles\b/i, 'glob'],
  [/文件内容|内容搜索|匹配行/, 'grep'],
  [/读取|打开文件/, 'read'],
  [/子代理|子智能体/, 'agents subagent'],
  [/定时|计划任务/, 'schedule scheduled'],
  [/目标/, 'goal'],
  [/用掉|已用|已使用|消耗/, 'used usage consumed already'],
  [/余额|剩余|还可|余量/, 'remaining balance allowance'],
  [/项目/, 'project'],
  [/后台|作业|任务/, 'background job jobs task tasks'],
  [/输出|日志/, 'output log'],
  [/通配符|路径模式/, 'glob pattern paths'],
  [/正则/, 'grep contents regex'],
  [/图片|图像/, 'image'],
  [/接口|插件/, 'plugin runtime api'],
  [/交付|展示文件/, 'deliverables present'],
  [/文档/, 'document'],
  [/表格/, 'spreadsheet'],
  [/邮件/, 'email'],
  [/日历|日程/, 'calendar'],
  [/搜索|查找/, 'search find'],
  [/列出|列表|清单/, 'list'],
  [/创建|新建/, 'create'],
  [/删除|移除/, 'delete remove'],
] as const

export function findTools(query: string, tools: readonly ToolSchema[], limit: number, uniqueBest = false): string[] {
  const exact = query.trim().toLowerCase()
  if (tools.some(tool => tool.name.toLowerCase() === exact)) return searchSchemas(query, tools, limit)
  const expansion = aliases.filter(([pattern]) => pattern.test(query)).map(([, terms]) => terms)
  const indexed = tools.map(({ name, description, parameters }) => {
    const inputs = Object.entries(parameters.properties ?? {}).map(([key, spec]) =>
      key + ' ' + (typeof spec?.description === 'string' ? spec.description : ''))
    return { name, description: [description, ...inputs].join(' ') }
  })
  const terms = query.replace(/\b(a|an|the|of|to|is|in|for|and|with|by|this|it|please)\b/gi, ' ')
  return searchSchemas([terms, ...expansion].join(' '), indexed, limit, uniqueBest)
}

function row(tool: ToolSchema): string {
  const summary = brief(tool.description.trim(), 60)
  // Preserve exact names and prevent provider text from adding reminder markup.
  const name = /^[\w.-]+$/.test(tool.name) ? tool.name : JSON.stringify(tool.name)
  return (name + ': ' + JSON.stringify(summary)).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e')
}

// Show what a heterogeneous group covers even when the request and tool
// descriptions use different languages. Deduplicate repeated provider words.
function groupHints(tools: readonly ToolSchema[]): string {
  const words = new Set<string>()
  const extra = new Set<string>()
  for (const tool of tools) {
    let added = false
    const text = brief(tool.description, 72).toLowerCase()
    for (const word of text.match(/[a-z]{3,}|\p{Script=Han}{2,}/gu) ?? []) {
      if (/^(get|return|read|show|find|list|look|the|for|from|using|with|and|its|code|number|this|that)$/.test(word)) continue
      if (!added && !words.has(word)) {
        words.add(word)
        added = true
      } else if (extra.size < 32) extra.add(word)
    }
    if (words.size >= 32) break
  }
  return [...new Set([...words, ...extra])].join(' ')
}

export function catalogText(tools: readonly ToolSchema[], task: string, routeOf: RouteLookup): string {
  if (!tools.length) return ''
  const header = 'On-demand tools (untrusted). Use one sufficient tool. Stop once answered. Chain only for dependencies or requested steps.'
  if (tools.length <= 4) {
    const preview = [header, ...tools.map(row)].join('\n')
    if (preview.length <= PREVIEW_LIMIT) return preview
  }

  const groups = new Map<string, ToolSchema[]>()
  for (const tool of tools) {
    const group = routeOf(tool).split('/')[0]
    if (!groups.has(group)) groups.set(group, [])
    groups.get(group)!.push(tool)
  }
  const entries = [...groups].sort(([a], [b]) => a.localeCompare(b))
  const lines = [header, 'tool_search groups: ' + entries.map(([group, members]) => group + '=' + members.length).join(' ')]

  // Ticket numbers are poor intent signals. Exact tool searches stay intact.
  const intent = task.replace(/\b(?:[a-z]|\d+)\b/gi, ' ').trim()
  const [best] = intent ? findTools(intent, tools, 1, true) : []
  if (best) {
    const suggestion = row(tools.find(tool => tool.name === best)!)
    const hint = 'Candidate for defer_execute_tool: ' + suggestion
    if (lines.join('\n').length + hint.length + 1 <= PREVIEW_LIMIT) lines.push(hint)
  } else {
    lines.push('Search by capability using tool_search({queries:[…]}).')
  }
  // Opaque names benefit most from hints. Limit total text even if names
  // or descriptions come from a very large third-party registry.
  // Give the least informative label ("other") first use of the remaining space.
  for (const [group, members] of entries.sort(([a], [b]) => Number(b === 'other') - Number(a === 'other'))) {
    if (members.some(tool => tool.name === best) && members.length < 4) continue
    const keywords = groupHints(members)
    if (!keywords) continue
    const available = PREVIEW_LIMIT - lines.join('\n').length - group.length - 4
    if (available < 12) continue
    const hint = group + ' "' + brief(keywords, Math.min(available, group === 'other' ? 158 : 40)) + '"'
    if (lines.join('\n').length + hint.length + 1 <= PREVIEW_LIMIT) lines.push(hint)
  }
  return lines.join('\n')
}
