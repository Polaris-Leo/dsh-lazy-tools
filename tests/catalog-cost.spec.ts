import { describe, expect, it } from 'vitest'
import type { ToolSchema } from '@deepseek-ai/dsh-llm'
import { catalogText, findTools, routeGroups } from '../src/catalog.ts'

function fixture(name: string, description: string): ToolSchema {
  return { name, description, parameters: { type: 'object', properties: {} } }
}

describe('bounded discovery across large tool families', () => {
  it('keeps the root list and short names without repeating definitions or clipping a name', () => {
    const tools = routeGroups.map(group => fixture(group + '_lookup', 'Detailed provider instructions.'))
    tools.push(fixture('z'.repeat(400), 'Lookup results.'))
    const index = catalogText(tools, 'files lookup', tool => tool.name.split('_')[0] === tool.name
      ? 'other/general' : tool.name.split('_')[0] + '/lookup')
    expect(index.length).toBeLessThanOrEqual(300)
    expect(index).toContain('files_lookup')
    expect(index).toContain(routeGroups.slice().sort().join(' '))
    expect(index).not.toContain('Detailed provider instructions')
    expect(index).not.toContain('zzzz')
  })

  it('labels expired candidates within the same budget without listing unrelated past tools', () => {
    const tools = routeGroups.map(group => fixture(group + '_lookup', 'Detailed provider instructions.'))
    const expired = new Set(['files_lookup', 'hidden_lookup'])
    const index = catalogText(tools, 'files lookup', tool => tool.name.split('_')[0] + '/lookup', expired)
    expect(index).toContain('files_lookup (expired, reload first)')
    expect(index).not.toContain('hidden_lookup')
    expect(index.length).toBeLessThanOrEqual(300)
  })

  it('uses a classified topic to find an opaque tool without overriding exact names', () => {
    const tools = [fixture('alpha', 'Process input.'), fixture('beta', 'Process input.')]
    const route = (tool: ToolSchema) => tool.name === 'beta' ? 'office/convert' : 'files/edit'
    expect(findTools('convert', tools, 1, false, route)).toEqual(['beta'])
    expect(findTools('alpha', tools, 1, false, route)).toEqual(['alpha'])
    expect(findTools('convert', tools.slice(0, 1), 1, false, route)).toEqual([])
  })

  it('prefers a verified current name, preserves explicit legacy use and ignores unsupported alias claims', () => {
    const current = fixture('graph', 'Query timeline records')
    const alias = fixture('old_graph', '【已弃用别名】旧版工具名，请改用 graph。原始描述：Query timeline records')
    const tools = [alias, current]
    expect(findTools('query timeline', tools, 3)).toEqual(['graph'])
    expect(findTools('请用旧别名查询 timeline', tools, 1)).toEqual(['old_graph'])
    expect(findTools('avoid deprecated aliases, query timeline', tools, 1)).toEqual(['graph'])
    for (const warning of ["don't use", 'never use', 'don’t use']) {
      expect(findTools(warning + ' the deprecated alias, query timeline', tools, 1)).toEqual(['graph'])
    }
    expect(findTools('old_graph', tools, 1)).toEqual(['old_graph'])
    expect(findTools('timeline', [alias], 1)).toEqual(['old_graph'])
    expect(findTools('timeline', [alias, { ...current, parameters: { type: 'object', required: ['key'] } }], 3)).toHaveLength(2)
    const english = fixture('legacy_graph', 'Deprecated alias for graph. Query timeline records')
    expect(findTools('query timeline', [current, english], 2)).toEqual(['graph'])
    expect(findTools('use legacy_graph to query timeline', [current, english], 1)).toEqual(['legacy_graph'])
  })

  it('labels equivalent names in the bounded catalog without promoting a legacy name or injecting markup', () => {
    const tools = [
      fixture('graph', 'Query timeline <secret>'),
      fixture('old_graph', 'Deprecated alias for graph. Query timeline'),
      ...['files', 'jobs', 'office', 'memory'].map(name => fixture(name, 'Unrelated')),
    ]
    const route = (tool: ToolSchema) => tool.name + '/lookup'
    const current = catalogText(tools, 'timeline', route)
    expect(current).toContain('graph (preferred)')
    expect(current).not.toContain('Query timeline')
    expect(current.split('Candidates:').at(-1)).not.toContain('old_graph')
    expect(current).not.toContain('<secret>')
    const legacy = catalogText(tools, 'use legacy alias for timeline', route)
    expect(legacy).toContain('old_graph (legacy for graph)')
    expect(legacy.length).toBeLessThanOrEqual(300)
  })

  it('separates two explicitly requested legacy capabilities even with unrelated data in the request', () => {
    const tools = [
      fixture('graph', '实体关系图 3 operations. Ledger links and references'),
      fixture('old_graph', 'Deprecated alias for graph. Ledger links and references'),
      fixture('time', '语义时空图 2 operations. Timeline'),
      fixture('old_time', 'Deprecated alias for time. Timeline'),
    ]
    expect(findTools('Ledger links and references. 使用语义时空图旧别名', tools, 1)).toEqual(['old_time'])
  })

  it('does not turn a request to list paused jobs into an edit', () => {
    const tools = [fixture('schedule_edit', 'Edit scheduled tasks'), fixture('schedule_list', 'List scheduled tasks')]
    expect(findTools('列出我的定时任务，包括已暂停的。', tools, 1)).toEqual(['schedule_list'])
  })

  it('matches Chinese capability words embedded in a longer question', () => {
    const tools = [fixture('a', '检查服务'), fixture('b', '北斗图谱核验服务')]
    expect(findTools('请帮我核验北斗图谱的情况', tools, 1)).toEqual(['b'])
  })
})
