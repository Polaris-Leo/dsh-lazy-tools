import { validRoute } from './catalog.ts'
import type { Batch } from './status.ts'

export interface ClassificationResult {
  routes: Map<number, string>
  error?: Batch['error']
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

// A single JSON payload can be surrounded by prose or Markdown. Never pick
// a candidate from several answers, or read an unfinished reasoning block.
function payload(text: string): unknown {
  const answer = text.trim().replace(/^<think>[\s\S]*?<\/think>/i, '')
  if (/<\/?think>/i.test(answer)) return
  let json: string | undefined
  let depth = 0, start = 0, quoted = false
  for (let i = 0; i < answer.length; i++) {
    const ch = answer[i]
    if (quoted) {
      if (ch === '\\') i++
      else if (ch === '"') quoted = false
    } else if (ch === '"' && depth) {
      quoted = true
    } else if (ch === '{' || ch === '[') {
      if (depth++ === 0) start = i
    } else if (depth && (ch === '}' || ch === ']')) {
      depth--
      if (depth) continue
      const part = answer.slice(start, i + 1)
      // Skip bracketed headings and citations, never a second mapping.
      if (/^(?:\[[^{}[\]"]+\]|\{[^{}[\]"]+\})$/.test(part)) continue
      if (json) return
      json = part
    }
  }
  if (!json || depth) return
  // JSON.parse keeps only the last duplicate. Count keys in the source
  // (skipping quoted values) and compare with the surviving object keys.
  let keys = 0
  for (const match of json.matchAll(/"(?:[^"\\]|\\.)*"(\s*:)?/g)) {
    if (match[1]) keys++
  }
  const value: unknown = JSON.parse(json, (_, item: unknown) => {
    if (object(item)) keys -= Object.keys(item).length
    return item
  })
  if (keys === 0) return value
}

function normalize(value: unknown) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_ /-]+$/.test(value)) return
  const route = value.trim().toLowerCase().replace(/ *\/ */g, '/').replace(/ +/g, '_')
  if (validRoute(route)) return route
}

export function parseClassification(text: string, size: number): ClassificationResult {
  const routes = new Map<number, string>()
  if (!text.trim()) return { routes, error: 'empty' }
  let data: unknown
  try {
    data = payload(text)
  } catch {
    return { routes, error: 'invalid' }
  }
  if (object(data) && Object.keys(data).length === 1) data = data.routes ?? data.results ?? data

  // Only explicit batch ids are authoritative. Do not infer positions
  // from array order or shift an apparently one-based response.
  const entries = new Map<number, unknown>()
  const invalid = { routes, error: 'invalid' } as const
  if (!object(data) && !Array.isArray(data)) return invalid
  for (const [key, value] of Object.entries(data)) {
    const id: unknown = Array.isArray(data) ? (object(value) ? value.id : undefined) : key
    if (typeof id !== 'number' && typeof id !== 'string') return invalid
    if (!/^(0|[1-9]\d*)$/.test(String(id)) || Number(id) >= size || entries.has(Number(id))) return invalid
    let route: unknown = value
    if (object(value)) {
      if ('id' in value && value.id !== Number(id) && value.id !== String(id)) return invalid
      if ('route' in value && ('group' in value || 'topic' in value)) return invalid
      route = typeof value.group === 'string' && typeof value.topic === 'string'
        ? value.group + '/' + value.topic : value.route
    }
    entries.set(Number(id), route)
  }
  for (const [id, value] of entries) {
    const route = normalize(value)
    if (route) routes.set(id, route)
  }
  if (routes.size < entries.size) return { routes, error: 'invalidRoute' }
  if (routes.size < size) return { routes, error: 'missing' }
  return { routes }
}
