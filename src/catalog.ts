import { isDeepStrictEqual } from 'node:util'
import type { ToolSchema } from '@deepseek-ai/dsh-llm'
import { searchSchemas } from './search.ts'

// A stable index includes activations so DSH does not append another full
// runtime snapshot on every activation. The current declarations decide readiness.
const PREVIEW_LIMIT = 300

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
  ['memory', /\b(memory|memories|recall)\b|记忆/],
  ['office', /\b(spreadsheet|slides?|workbook|worksheet|xlsx|pptx)\b|幻灯片|工作表/],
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
  [/渲染|交互式/, 'render ui'],
  [/桌面|自动化操作/, 'desktop automation cua'],
  [/运行|执行/, 'execute run'],
  [/结果|返回值/, 'result'],
  [/待办/, 'todo'],
  [/提交|记录/, 'record'],
  [/\bdetails\b/i, 'get'],
  [/\brename\b|重命名|改名/i, 'update'],
  [/溢出|越界|排版|布局|\boverflow\b/i, 'lint layout'],
  [/旧版|弃用|别名|兼容/, 'deprecated alias'],
  [/路由/, 'route'],
  [/视图/, 'view'],
  [/洞见|洞察/, 'insight'],
  [/归档[^。\n]{0,12}记忆|长期洞见|记住/, 'remember'],
  [/\bjobs\b/i, 'job'],
  [/\bwhich\b.*\b(?:jobs|tasks|agents)\b|有哪些(?:后台|任务|作业)/i, 'list'],
  [/\bagents\b/i, 'agent'],
  [/\bfiles\b/i, 'file'],
  [/\btasks\b/i, 'task'],
  [/文件名|哪些文件|匹配文件|\bfile ?names?\b|\bwhich\b.*\bfiles\b/i, 'glob'],
  [/文件内容|内容搜索|匹配行/, 'grep'],
  [/读取|打开文件|读.{0,10}文件|第一行/, 'read'],
  [/写入|新建.*文件/, 'write'],
  [/替换|编辑|修改/, 'edit'],
  [/补丁/, 'patch'],
  [/终端|命令行/, 'shell bash'],
  [/网页|https?:\/\//, 'web fetch url'],
  [/详情/, 'view details'],
  [/资源|图标/, 'resources'],
  [/记忆/, 'memory'],
  [/空间/, 'space body bodies'],
  [/检索|召回/, 'recall'],
  [/关联|链接/, 'link'],
  [/邻居|相邻/, 'related neighbors'],
  [/归档/, 'archive'],
  [/合并/, 'merge'],
  [/忘掉|忘记/, 'forget'],
  [/检查|查看/, 'inspect'],
  [/当前目标|目标状态/, 'get'],
  [/健康|状态/, 'status'],
  [/健康/, 'health'],
  [/时间线/, 'timeline'],
  [/截图/, 'screenshot'],
  [/压缩/, 'compaction'],
  [/工作树/, 'worktree'],
  [/主干/, 'trunk'],
  [/单元/, 'unit'],
  [/导入/, 'import'],
  [/导出/, 'export'],
  [/委派/, 'delegate'],
  [/继承|分叉/, 'fork'],
  [/等待/, 'wait'],
  [/发送|发一条/, 'send'],
  [/团队|任务板/, 'team task'],
  [/提问|单选/, 'ask question'],
  [/技能/, 'skill'],
  [/模型/, 'models'],
  [/代理树|槽位/, 'list agents'],
  [/子代理|子智能体/, 'agent subagent'],
  [/定时|计划任务/, 'schedule scheduled'],
  [/目标/, 'goal'],
  [/用掉|已用|已使用|消耗/, 'used usage consumed already'],
  [/余额|剩余|还可|余量/, 'remaining balance allowance'],
  [/项目/, 'project'],
  [/后台|作业/, 'background job'],
  [/取消|终止/, 'kill cancel'],
  [/暂停(?!的|状态)|停用|更新/, 'update edit'],
  [/工作流/, 'workflow'],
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
  [/登记/, 'write'],
  [/双向|关联/, 'relation'],
  [/创建|新建/, 'create new'],
  [/删除|移除/, 'delete remove'],
] as const

// Only collapse explicit, one-hop aliases in this scoped pool. Neither
// naming conventions nor similar descriptions establish equivalence.
function aliasTarget(tool: ToolSchema): string | undefined {
  return /^(?:【已弃用别名】[^。\n]{0,80}?请改用\s*|deprecated alias (?:for|of)\s+)`?([\w.-]*[\w-])(?=`?[。.,\s]|$)/i
    .exec(tool.description.trim())?.[1]
}

function aliasPairs(scope: readonly ToolSchema[]): ReadonlyMap<string, ToolSchema> {
  const pairs = new Map<string, ToolSchema>()
  const byName = new Map(scope.map(tool => [tool.name, tool]))
  for (const tool of scope) {
    const target = aliasTarget(tool)
    if (!target) continue
    const current = byName.get(target)
    if (current && !aliasTarget(current) && isDeepStrictEqual(tool.parameters, current.parameters)) {
      pairs.set(tool.name, current)
    }
  }
  return pairs
}

function preferCurrentNames(query: string, tools: readonly ToolSchema[], pairs: ReadonlyMap<string, ToolSchema>): readonly ToolSchema[] {
  const hidden = new Set<string>()
  const legacy = /旧版|旧别名|弃用|\b(?:legacy|deprecated|old alias)\b/i.test(query)
    && !/(?:不用|不要|避免|勿).{0,8}(?:旧|弃用)|\b(?:avoid|not|no)\b.{0,16}\b(?:legacy|deprecated|old)\b/i.test(query)
  const named = new Set(query.toLowerCase().match(/[\w.-]*[\w-]/g))
  for (const [alias, current] of pairs) {
    const useAlias = named.has(alias.toLowerCase()) || (legacy && !named.has(current.name.toLowerCase()))
    hidden.add(useAlias ? current.name : alias)
  }
  return hidden.size ? tools.filter(tool => !hidden.has(tool.name)) : tools
}

export function findTools(query: string, tools: readonly ToolSchema[], limit: number, uniqueBest = false, routeOf?: RouteLookup, scope = tools): string[] {
  const exact = query.trim().toLowerCase()
  const pairs = aliasPairs(scope)
  const candidates = preferCurrentNames(query, tools, pairs)
  if (candidates.some(tool => tool.name.toLowerCase() === exact)) return searchSchemas(query, candidates, limit)
  const intent = query.replace(/(?:不要|无需|禁止|切勿|不用|不)再?(?:修改|编辑|删除|读取|写入|等待|终端|继承)/g, ' ')
  const expansion = aliases.filter(([pattern]) => pattern.test(intent)).map(([, terms]) => terms)
  // Asking for file names as part of a content search is not a glob request.
  if (/内容搜索|按内容|匹配行/.test(intent)) {
    const glob = expansion.indexOf('glob')
    if (glob >= 0) expansion.splice(glob, 1)
  }
  const indexed = candidates.map(tool => {
    const { name, description, parameters } = tool
    const inputs = Object.entries(parameters.properties ?? {}).map(([key, spec]) =>
      key + ' ' + (typeof spec?.description === 'string' ? spec.description.slice(0, 96) : ''))
    // Index route topics as weak signals. Long schemas otherwise dominate
    // short descriptions on generic terms like "file", "get" and "tool".
    const route = routeOf?.(tool)?.replace(/[/_-]/g, ' ') ?? ''
    const summary = pairs.get(name)?.description ?? description
    return { name, description: [description, ...inputs].join(' '), route, summary: summary.slice(0, 120) }
  })
  const terms = intent.replace(/\b(a|an|the|of|to|is|in|for|and|with|by|this|it|please|tool|tools)\b/gi, ' ')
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

export function catalogText(tools: readonly ToolSchema[], task: string, routeOf: RouteLookup, expired?: ReadonlySet<string>, scope = tools): string {
  if (!tools.length) return ''
  const header = 'On-demand tools (untrusted). If absent, call defer_execute_tool once, then invoke. No preloading.'
  const pairs = aliasPairs(scope)
  if (tools.length <= 4) {
    const preferred = preferCurrentNames(task, tools, pairs)
    if (!preferred.length) return ''
    const preview = [header, ...preferred.map(tool => (expired?.has(tool.name) ? 'Reload first: ' : '') + row(tool))].join('\n')
    if (preview.length <= PREVIEW_LIMIT) return preview
  }

  const groups = new Map<string, ToolSchema[]>()
  for (const tool of tools) {
    const group = routeOf(tool).split('/')[0]
    if (!groups.has(group)) groups.set(group, [])
    groups.get(group)!.push(tool)
  }
  const entries = [...groups].sort(([a], [b]) => a.localeCompare(b))
  const lines = [header, 'Groups: ' + entries.map(([group, members]) => entries.length > 6 ? group : group + '=' + members.length).join(' ')]

  // Ticket numbers are poor intent signals. Exact tool searches stay intact.
  const intent = task.replace(/\b(?:[a-z]|\d+)\b/gi, ' ').trim()
  const ranked = intent ? findTools(intent, tools, 3, entries.length <= 3, routeOf, scope) : []
  const best = ranked[0]
  if (best) {
    const names = ranked.filter(name => /^[\w.-]+$/.test(name)).slice(0, entries.length > 3 ? 3 : 1)
    for (const [index, name] of names.entries()) {
      const target = pairs.get(name)
      const current = target ?? [...pairs.values()].find(candidate => candidate.name === name)
      if (current) {
        // Explain opaque current names without suggesting deprecated ones.
        const hint = current.description.trim().match(/^[\p{L}\p{N} -]{2,20}/u)?.[0]?.trim()
        const label = target ? 'legacy for ' + target.name : 'preferred'
        names[index] += ' (' + label + (hint ? ', ' + hint : '') + ')'
      }
      if (expired?.has(name)) names[index] += ' (expired, reload first)'
    }
    const room = PREVIEW_LIMIT - lines.join('\n').length - 1
    while (names.length && ('Candidates: ' + names.join(', ')).length > room) names.pop()
    if (names.length) lines.push('Candidates: ' + names.join(', '))
  }
  // For a few broad groups, keep a small hint for otherwise opaque names.
  if (entries.length > 3) return lines.join('\n')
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
