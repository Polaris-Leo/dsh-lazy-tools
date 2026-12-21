import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createDeveloperMessage, freezeMessage, type Message } from '@deepseek-ai/dsh-llm'
import type { SessionEvent, SessionEventInput, SessionSeq } from '@deepseek-ai/dsh-session'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'lazy-tools:retired': { kind: 'lazy-tools:retired' }
  }
}

interface Meter {
  estimateMessage(message: Message): number
}

function receipt(seq: SessionSeq, tokens: number): SessionEventInput {
  return ['compaction/prune', {
    shadowedRange: { start: seq, end: seq },
    shadowedSeqs: [seq],
    shadowedTokenCount: tokens,
  }] as unknown as SessionEventInput
}

// A replacement with runtime-context provenance would become the host's
// newest snapshot on replay. An empty, separately owned developer update
// contributes no provider blocks and starts no new tool declarations.
function retire(edits: SessionEventInput[], seq: SessionSeq, position: { turn: number; step: number }, tokens: number): void {
  const message = createDeveloperMessage({ source: { kind: 'lazy-tools:retired' }, content: [] })
  edits.push(receipt(seq, tokens), ['developer/message', {
    turn: position.turn, step: position.step, message,
  }, {
    surfaceOp: { op: 'replace', startSeq: seq, endSeq: seq },
    sourceEventSeqs: [seq],
  }])
}

function siblings(message: Message): string | undefined {
  const source = message.source as { kind: string; form?: string; sections?: { name: string; text: string }[] }
  if (source.form !== 'snapshot' || !Array.isArray(source.sections) || message.content.length !== 1) return
  const others = source.sections.filter(section => section.name !== 'lazy-tools:catalog')
  if (others.length !== source.sections.length - 1) return
  const block = message.content[0]
  const body = source.sections.map(section => section.text).join('\n\n')
  if (block.type !== 'text') return
  // Skip unfamiliar renderers, additional notices or other untracked text.
  const intro = 'The following information describes your current session'
  const supersedes = '. It replaces earlier versions of this context, including any retained in conversation summaries.'
  if (![':', supersedes].some(suffix =>
    block.text === '<system-reminder>\n' + intro + suffix + '\n\n' + body + '\n</system-reminder>')) return
  return JSON.stringify(others)
}

/** Developer updates must be logged under the currently open step, even
 * when the snapshot they replace came from a much earlier turn. */
export function trimCatalogHistory(ctx: Context, session: Agent['session'], position: { turn: number; step: number }, expired: ReadonlySet<string>): void {
  const meter = tokenMeter(ctx)
  if (!meter?.estimateMessage || !session.surface?.nodes) return
  const edits: SessionEventInput[] = []
  let latestSiblings: string | undefined
  const removals = new Map<string, SessionEvent<'developer/message'>>()
  for (const seq of [...session.surface.nodes].reverse()) {
    const result = session.eventAt(seq)
    if (result?.type === 'user/message' && String(result.data.source.kind) === 'runtime-context') {
      const key = result.surfaceOp === 'append' ? siblings(result.data) : undefined
      // Keep the latest snapshot, and boundaries where host context changed.
      if (key !== undefined && key === latestSiblings) {
        retire(edits, seq, position, meter.estimateMessage(result.data))
      }
      latestSiblings = key
      continue
    }
    if (result?.type === 'developer/message' && result.data.message.source.kind === 'tool-registry') {
      const { message } = result.data
      const block = message.content[0]
      // Only fold a closed cycle belonging to an expired activation.
      // Mixed updates, open additions and other producers remain authoritative.
      if (result.surfaceOp !== 'append' || message.content.length !== 1 || result.data.turn >= position.turn) {
        removals.clear()
      } else if (block.type === 'tool-removal' && expired.has(block.toolName)) {
        removals.set(block.toolName, result)
      } else if (block.type === 'tool-addition') {
        const removal = removals.get(block.toolName)
        if (removal) {
          retire(edits, seq, position, meter.estimateMessage(message))
          retire(edits, removal.seq, position, meter.estimateMessage(removal.data.message))
          removals.delete(block.toolName)
        }
      }
      continue
    }
  }
  if (edits.length) session.append(edits)
}

function tokenMeter(ctx: Context): Meter | undefined {
  return (ctx as unknown as { get(name: 'tokenMeter'): Meter | undefined }).get('tokenMeter')
}

/**
 * Project old tool output once per turn, before DSH prices the next request.
 * Traverse the live surface backwards: retain the newest complete copy even
 * across a restart, and never bring shadowed or offloaded content back.
 */
export function trimToolHistory(ctx: Context, session: Agent['session'], turn: number): void {
  // Token meter and compaction event types belong to optional host packages.
  const meter = tokenMeter(ctx)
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
    edits.push(receipt(seq, tokens), ['tool/result', { ...result.data, message: shorter }, {
      surfaceOp: { op: 'replace', startSeq: seq, endSeq: seq },
      sourceEventSeqs: [seq],
    }])
  }
  if (edits.length) session.append(edits)
}
