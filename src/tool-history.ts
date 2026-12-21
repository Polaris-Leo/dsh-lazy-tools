import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { freezeMessage, type ToolResultMessage } from '@deepseek-ai/dsh-llm'
import type { SessionEventInput } from '@deepseek-ai/dsh-session'

interface Meter {
  estimateMessage(message: ToolResultMessage): number
}

/**
 * Project old tool output once per turn, before DSH prices the next request.
 * Traverse the live surface backwards: retain the newest complete copy even
 * across a restart, and never bring shadowed or offloaded content back.
 */
export function trimToolHistory(ctx: Context, session: Agent['session'], turn: number): void {
  // Token meter and compaction event types belong to optional host packages.
  const meter = (ctx as unknown as { get(name: 'tokenMeter'): Meter | undefined }).get('tokenMeter')
  if (!meter?.estimateMessage || !session.surface?.nodes || !session.deriveEventMessage) return

  const seen = new Map<string, Set<string>>()
  const edits: SessionEventInput[] = []
  for (const seq of [...session.surface.nodes].reverse()) {
    const result = session.eventAt(seq)
    if (result?.type !== 'tool/result' || result.surfaceOp !== 'append' || result.data.message.isError) continue
    const sources = result.sourceEventSeqs
    if (sources?.length !== 1) continue
    const call = session.eventAt(sources[0])
    if (call?.type !== 'tool/call' || call.data.turn !== result.data.turn
      || call.data.callId !== result.data.message.source.callId) continue

    const message = session.deriveEventMessage(result)
    if (message?.role !== 'tool' || message.isError || message.content.length !== 1) continue
    const block = message.content[0]
    if (block.type !== 'text') continue
    const { name } = call.data
    const { text } = block
    let replacement: string
    if (name === 'tool_search' || name === 'defer_execute_tool') {
      if (text.includes('not_found')) continue
      replacement = '[past lookup; reload if absent]'
    } else {
      if (text.length < 512) continue
      let outputs = seen.get(name)
      if (!outputs) seen.set(name, outputs = new Set())
      if (!outputs.has(text)) {
        outputs.add(text)
        continue
      }
      replacement = '[identical output repeated later]'
    }
    if (turn - result.data.turn < 2 || text.length <= replacement.length) continue
    const shorter = freezeMessage({ ...message, content: [{ type: 'text' as const, text: replacement }] })
    const tokens = meter.estimateMessage(message)
    if (tokens <= meter.estimateMessage(shorter)) continue
    // Pair the host's pruning receipt with its surface replacement in the
    // same append. The original result and its call remain in the event log.
    edits.push(['compaction/prune', {
      shadowedRange: { start: seq, end: seq },
      shadowedSeqs: [seq],
      shadowedTokenCount: tokens,
    }] as unknown as SessionEventInput, ['tool/result', { ...result.data, message: shorter }, {
      surfaceOp: { op: 'replace', startSeq: seq, endSeq: seq },
      sourceEventSeqs: [seq],
    }])
  }
  if (edits.length) session.append(edits)
}
