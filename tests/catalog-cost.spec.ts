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

  it('matches Chinese capability words embedded in a longer question', () => {
    const tools = [fixture('a', '检查服务'), fixture('b', '北斗图谱核验服务')]
    expect(findTools('请帮我核验北斗图谱的情况', tools, 1)).toEqual(['b'])
  })
})
