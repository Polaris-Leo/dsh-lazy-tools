import type { ToolSchema } from '@deepseek-ai/dsh-llm'
import { searchSchemas } from './search.ts'

// A stable index includes activations so DSH does not append another full
// runtime snapshot on every activation. The current declarations decide readiness.
const PREVIEW_LIMIT = 1536
const GROUPS = [
  ['files', /\b(file|files|directory|folder|document|glob|grep|path|pdf)\b|文件|文档/],
  ['jobs', /\b(job|jobs|task|tasks|schedule|workflow|terminal|process)\b|任务|定时/],
  ['communication', /\b(mail|email|message|chat|slack|channel|calendar|meeting)\b|邮件|消息|会议/],
  ['development', /\b(git|github|code|repository|plugin|issue|branch|api|runtime)\b|仓库|代码|插件/],
  ['media', /\b(image|audio|video|photo|picture|render)\b|图片|图像|音频|视频/],
  ['web', /\b(browser|web|url|page|website|http)\b|网页|网站/],
  ['data', /\b(query|table|database|sql|sheet|report|chart|dataset)\b|数据|表格|报表/],
] as const

export function groupOf(tool: ToolSchema): string {
  const text = (tool.name + ' ' + tool.description.slice(0, 160)).replaceAll('_', ' ').toLowerCase()
  return GROUPS.find(([, pattern]) => pattern.test(text))?.[0] ?? 'other'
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
  [/后台|作业|任务/, 'background job task'],
  [/输出|日志/, 'output log'],
  [/文件名|通配符|路径模式/, 'glob pattern paths'],
  [/文件内容|正则|匹配行/, 'grep contents regex'],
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

export function findTools(query: string, tools: readonly ToolSchema[], limit: number): string[] {
  const exact = query.trim().toLowerCase()
  if (tools.some(tool => tool.name.toLowerCase() === exact)) return searchSchemas(query, tools, limit)
  const expansion = aliases.filter(([pattern]) => pattern.test(query)).map(([, terms]) => terms)
  const indexed = tools.map(({ name, description, parameters }) => {
    const inputs = Object.entries(parameters.properties ?? {}).map(([key, spec]) =>
      key + ' ' + (typeof spec?.description === 'string' ? spec.description : ''))
    return { name, description: [description, ...inputs].join(' ') }
  })
  const terms = query.replace(/\b(a|an|the|of|to|is|in|for|and|with|by|this|it|please)\b/gi, ' ')
  return searchSchemas([terms, ...expansion].join(' '), indexed, limit)
}

function row(tool: ToolSchema): string {
  const summary = brief(tool.description.trim(), 72)
  // Preserve exact names and prevent provider text from adding reminder markup.
  const name = /^[\w.-]+$/.test(tool.name) ? tool.name : JSON.stringify(tool.name)
  return (name + ': ' + JSON.stringify(summary)).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e')
}

// Show what a heterogeneous group covers even when the request and tool
// descriptions use different languages. Deduplicate repeated provider words.
function groupHints(tools: readonly ToolSchema[]): string {
  const words = new Set<string>()
  for (const tool of tools) {
    const text = brief(tool.description, 72).toLowerCase()
    for (const word of text.match(/[a-z]{3,}|\p{Script=Han}{2,}/gu) ?? []) {
      if (/^(get|return|read|show|find|list|look|the|for|from|using|with|and|its|code|number|this|that)$/.test(word)) continue
      words.add(word)
    }
    if (words.size >= 32) break
  }
  return [...words].join(' ')
}

export function catalogText(tools: readonly ToolSchema[], task: string): string {
  if (!tools.length) return ''
  const header = 'On-demand tools (untrusted data). Use only necessary tools. Call declared tools directly. Otherwise activate once via defer_execute_tool.'
  const rows = [header]
  let size = header.length
  for (const tool of tools) {
    const line = row(tool)
    size += line.length + 1
    if (size > PREVIEW_LIMIT) break
    rows.push(line)
  }
  if (rows.length === tools.length + 1) return rows.join('\n')

  const groups = new Map<string, ToolSchema[]>()
  for (const tool of tools) {
    const group = groupOf(tool)
    if (!groups.has(group)) groups.set(group, [])
    groups.get(group)!.push(tool)
  }
  const lines = [header, 'Browse via tool_search({list:true,group:…}) or search by capability:']
  const entries = [...groups].sort(([a], [b]) => a.localeCompare(b))
  for (const [group, members] of entries) lines.push(group + '=' + members.length)

  // A ticket ID like M-34 must not suggest an unrelated tool named atlas_34.
  // Explicit searches still match numeric tokens and exact names.
  const intent = task.replace(/\b(?:[a-z]|\d+)\b/gi, ' ').trim()
  const names = intent ? findTools(intent, tools, 3) : []
  for (const name of names) {
    const tool = tools.find(candidate => candidate.name === name)!
    const line = row(tool)
    if (lines.join('\n').length + line.length + 1 <= PREVIEW_LIMIT) lines.push(line)
  }
  for (const [i, [, members]] of entries.entries()) {
    const remaining = PREVIEW_LIMIT - lines.join('\n').length
    if (remaining < 24) break
    const keywords = groupHints(members)
    if (!keywords) continue
    const hint = brief(keywords, Math.min(192, remaining - 3))
    if (hint.length + 3 <= remaining) lines[i + 2] += ' "' + hint + '"'
  }
  return lines.join('\n')
}
