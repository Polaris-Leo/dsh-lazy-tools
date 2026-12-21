/** Read-only view shared with the browser. No tool metadata or user data. */
export const STATUS_CHANNEL = '/lazy-tools-classification'

export interface ClassificationStatus {
  turn: number
  classified: number
  pending: number
  fallback: number
}

type Response = { ok: true; value: ClassificationStatus | null }

export interface StatusClient {
  rpc: {
    call(channel: string, endpoint: string, payload: { sessionId: string }): Promise<Response>
  }
}

export interface StatusHost {
  rpc: {
    handle(channel: string, handler: (endpoint: string, payload: unknown) => Promise<Response>): unknown
  }
}

export function statusHandler(read: (sessionId: string) => ClassificationStatus | null) {
  return async (endpoint: string, payload: unknown): Promise<Response> => {
    const id = (payload as { sessionId?: unknown } | null)?.sessionId
    return { ok: true, value: endpoint === 'current' && typeof id === 'string' && id ? read(id) : null }
  }
}
