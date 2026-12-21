import { createElement, useEffect, useState } from 'react'
import { STATUS_CHANNEL, type ClassificationStatus, type StatusClient } from '../status.ts'
import type { ConfigForm } from './contracts.ts'

interface Props {
  connection: StatusClient
  form: ConfigForm
  sessionId?: string
  turn: { status?: string; turn?: number }
  t: (key: string) => string
}

// All mounted turns share a single read and timer per conversation. A new
// completion publishes its snapshot to older tails too, clearing their counts.
type Listener = (value: ClassificationStatus | null) => void
const sessions = new WeakMap<StatusClient, Map<string, ReturnType<typeof watch>>>()

function watch(connection: StatusClient, form: ConfigForm, sessionId: string) {
  const listeners = new Set<Listener>()
  let epoch = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  function refresh() {
    const token = ++epoch
    clearTimeout(timer)
    const started = Date.now()
    async function read() {
      if (token !== epoch) return
      let value: ClassificationStatus | null = null
      if (form.getSnapshot().value?.autoClassify === true) {
        try {
          const response = await connection.rpc.call(STATUS_CHANNEL, 'current', { sessionId })
          if (response.ok) value = response.value
        } catch { /* Optional host service. */ }
      }
      if (token !== epoch) return
      for (const notify of listeners) notify(value)
      if (value?.pending && Date.now() - started < 120_000) timer = setTimeout(read, 1200)
    }
    queueMicrotask(() => { void read() })
  }
  const unsubscribe = form.subscribe(refresh)
  return {
    subscribe(listener: Listener) {
      listeners.add(listener)
      refresh()
      return () => {
        listeners.delete(listener)
        if (listeners.size) return
        epoch++
        clearTimeout(timer)
        unsubscribe()
        sessions.get(connection)?.delete(sessionId)
      }
    },
  }
}

export function ClassificationTail({ turn, connection, sessionId, t, form }: Props) {
  const [snapshot, setSnapshot] = useState<(ClassificationStatus & { id: string }) | null>(null)
  const number = turn.turn
  const closed = turn.status === 'closed'
  useEffect(() => {
    if (!closed || !sessionId || number === undefined || !connection) return
    const feeds = sessions.get(connection) ?? new Map<string, ReturnType<typeof watch>>()
    sessions.set(connection, feeds)
    const feed = feeds.get(sessionId) ?? watch(connection, form, sessionId)
    feeds.set(sessionId, feed)
    return feed.subscribe(value => {
      setSnapshot(value?.turn === number ? { ...value, id: sessionId } : null)
    })
  }, [connection, sessionId, number, closed, form])
  if (!snapshot || !closed || snapshot.id !== sessionId || snapshot.turn !== number) return null
  const parts = [t('classified') + ' ' + snapshot.classified]
  if (snapshot.pending) parts.push(t('pending') + ' ' + snapshot.pending)
  if (snapshot.fallback) parts.push(t('fallback') + ' ' + snapshot.fallback)
  return createElement('div', {
    role: 'status',
    style: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary, currentColor)', padding: '4px 0' },
  }, parts.join(' · '))
}
