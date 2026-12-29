import { describe, expect, it } from 'vitest'
import { searchSchemas } from '../src/search.ts'

describe('discovery ranking', () => {
  it('finds literal Chinese phrases inside longer descriptions', () => {
    expect(searchSchemas('搜索工作区文件', [
      { name: 'workspace-search', description: '读取并搜索工作区文件。' },
      { name: 'workspace-open', description: '读取工作区设置。' },
    ], 5)).toEqual(['workspace-search'])
  })

  it('ranks a literal phrase ahead of a match assembled from Chinese words', () => {
    expect(searchSchemas('文件搜索', [
      { name: 'settings', description: '编辑文件。' },
      { name: 'workspace', description: '读取并搜索工作区文件。' },
      { name: 'shortcut', description: '文件搜索支持路径通配符。' },
    ], 5)).toEqual(['shortcut', 'workspace'])
  })

  it('recognizes English names adjoining Chinese words', () => {
    expect(searchSchemas('GitHub仓库', [
      { name: 'gitlab', description: '查询仓库的提交记录。' },
      { name: 'github', description: '访问GitHub仓库并查看提交记录。' },
    ], 2)).toEqual(['github', 'gitlab'])
  })

  it('keeps exact compound names first with a tight limit', () => {
    expect(searchSchemas('  GitHub_Search ', [
      { name: 'github', description: 'GitHub search for pull requests.' },
      { name: 'github_search', description: 'Look up issues.' },
    ], 1)).toEqual(['github_search'])
  })

  it('preserves English name-token and description ranking', () => {
    expect(searchSchemas('workspace files', [
      { name: 'documents', description: 'Read workspace files.' },
      { name: 'files_search', description: 'Find files in the workspace.' },
      { name: 'git_status', description: 'Report Git changes.' },
    ], 5)).toEqual(['files_search', 'documents'])
  })
})

it('keeps phrase hints, exact names and tied hints without reading English routes', () => {
  const schemas = [
    { name: 'first', description: '搜索文件', summary: '搜索文件', get route(): string { throw Error('unneeded route') } },
    { name: 'second', description: '搜索文件' },
  ]
  expect(searchSchemas('搜索文件', schemas, 2, true)).toEqual(['first', 'second'])
  expect(searchSchemas('搜索文件', [schemas[1], { name: 'third', description: '搜索文件' }], 2, true)).toEqual([])
  expect(searchSchemas('搜索文件', [...schemas, { name: '搜索文件', description: '' }], 1)).toEqual(['搜索文件'])
})
