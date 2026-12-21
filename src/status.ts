/** Settings-only wire format. Never attach this data to a model request. */
export const STATUS_CHANNEL = '/lazy-tools-classification'
export type Operation = 'retry' | 'reclassify'
export type Phase = 'pending' | 'running' | 'failed' | 'capacity' | 'done'
export interface Batch {
  started: number
  duration?: number
  model: string
  reason: 'auto' | Operation
  size: number
  succeeded: number
  error?: 'provider' | 'timeout' | 'invalid' | 'empty' | 'truncated' | 'missing' | 'invalidRoute' | 'cancelled' | 'storage'
}
export interface ToolRow {
  name: string
  description: string
  route: string
  source: 'builtin' | 'manual' | 'ai' | 'local'
  load: 'resident' | 'active' | 'deferred' | 'registered'
  phase?: Phase
}
export interface Dashboard {
  tools: ToolRow[]
  enabled: boolean
  live: boolean
  batches: Batch[]
  progress: Record<Phase, number>
  revision: string
  models: string[]
  retryModels: string[]
  unsaved: number
  busy: boolean
}
export type Response = { ok: true; value: Dashboard } | { ok: false; error: 'stale' | 'unavailable' }
export interface StatusClient {
  rpc: { call(channel: string, endpoint: string, payload: { revision?: string }): Promise<Response> }
}
interface Peer { principal?: { kind?: string } }
export interface StatusHost {
  rpc: { handle(channel: string, handler: (endpoint: string, payload: unknown, signal: AbortSignal, peer?: Peer) => Promise<Response>): unknown }
}

/** Only the owner admitted by the DSH host may inspect a profile or start a paid task. */
export function ownerOnly(handler: ReturnType<typeof statusHandler>, writable: () => boolean) {
  return async (endpoint: string, payload: unknown, signal: AbortSignal, peer?: Peer): Promise<Response> => {
    if (peer?.principal?.kind !== 'owner' || signal.aborted || (endpoint !== 'snapshot' && !writable())) {
      return { ok: false, error: 'unavailable' }
    }
    return handler(endpoint, payload)
  }
}

export function statusHandler(read: () => Dashboard, refresh: () => void, run: (op: Operation) => boolean) {
  return async (endpoint: string, payload: unknown): Promise<Response> => {
    if (endpoint === 'snapshot') return { ok: true, value: read() }
    if (endpoint !== 'refresh' && endpoint !== 'retry' && endpoint !== 'reclassify') {
      return { ok: false, error: 'unavailable' }
    }
    const revision = (payload as { revision?: unknown } | null)?.revision
    if (endpoint !== 'refresh' && (typeof revision !== 'string' || revision !== read().revision)) {
      return { ok: false, error: 'stale' }
    }
    refresh()
    if (endpoint !== 'refresh') {
      const current = read()
      if (revision !== current.revision) return { ok: false, error: 'stale' }
      if (!current.enabled || current.busy || !run(endpoint)) return { ok: false, error: 'unavailable' }
    }
    return { ok: true, value: read() }
  }
}
