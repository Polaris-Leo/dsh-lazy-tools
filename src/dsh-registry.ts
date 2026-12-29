import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Context } from '@deepseek-ai/cordis'
import { RUN_CODE_NAME, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { ToolStep } from '@deepseek-ai/dsh-tools/pipeline'

interface ScopeLayer {
  admits(name: string): boolean
  candidates(scope: Agent): ReadonlyMap<string, unknown>
  restrictions: { append(filter: { readonly deny?: ReadonlySet<string> }): () => void }
}

/** The parts of the DSH 0.3 registry that have no public extension API. */
function internals(tools: Context['tools']) {
  return tools as unknown as {
    selectBaseRoot(scope: Agent): { bindings?(scope: Agent): readonly ToolDefinition[] }
    registrations: { getAll(scope: Agent): readonly ToolDefinition[] }
    layers: {
      peek(scope: Agent): ScopeLayer | undefined
      effect(ctx: Context, apply: (layer: ScopeLayer) => () => void, options: { label: string }): () => void
    }
  }
}

/**
 * DSH filters inherited registrations, but not a scope's own tools. Apply the
 * same filter to our local discovery entries. Without this, a worker restricted
 * to a few tools sees discovery instead, and its execution guard rejects it.
 * Keep the unscoped inventory complete for DSH's registration checks.
 */
export function installDiscovery(agent: Agent, entries: readonly ToolDefinition[]): () => void {
  const tools = agent.ctx.tools
  const { layers } = internals(tools)
  const admitted = (name: string) => layers.peek(agent)?.admits(name) ?? true
  return tools.include({
    get(name, scope) {
      return entries.find(entry => entry.name === name && (scope === undefined || admitted(name)))
    },
    getAll(scope) {
      return scope === undefined ? entries : entries.filter(entry => admitted(entry.name))
    },
  })
}

export interface DeferMask {
  /** Ignore just this mask for one synchronous catalog read. */
  without<T>(read: () => T): T
  dispose(): void
}

/** Install an independently owned inherited restriction on the exact agent scope. */
export function installMask(agent: Agent, names: ReadonlySet<string>): DeferMask {
  // DSH 0.3's public restrict() copies the deny list. Own the layer entry so
  // catalog reads can suspend this mask without disposing or recreating it.
  let suspended = false
  const dispose = internals(agent.ctx.tools).layers.effect(agent.ctx, (layer) =>
    layer.restrictions.append({
      get deny() { return suspended ? undefined : names },
    }), { label: 'lazy-tools: deferred tool restriction' },
  )
  return {
    without(read) {
      suspended = true
      try {
        return read()
      } finally {
        suspended = false
      }
    },
    dispose,
  }
}

export function readCatalog(tools: Context['tools'], agent: Agent) {
  const entries = tools.getAll(agent)
  const registry = internals(tools)
  // A PTC root exposes run_code as its declaration. Its bindings() method
  // returns the scoped tools that the SDK and nested calls actually use.
  const definitions = entries.some(({ name }) => name === RUN_CODE_NAME)
    ? registry.selectBaseRoot(agent).bindings?.(agent) ?? entries
    : entries
  const owned = registry.layers.peek(agent)?.candidates(agent)
  const inherited = new Set(registry.registrations.getAll(agent).map(({ name }) => name))
  for (const name of owned?.keys() ?? []) inherited.delete(name)
  return { definitions, inherited }
}

const listeners = new Set<(agent: Agent) => void>()
let restoreCapture: (() => void) | undefined

/** The DSH 0.3 loop has no event before tool capture on every model step. */
export function beforeToolCapture(listener: (agent: Agent) => void): () => void {
  if (listeners.size === 0) {
    const capture = ToolStep.capture
    const wrapped: typeof capture = (tools, agent) => {
      for (const prepare of listeners) prepare(agent)
      return capture(tools, agent)
    }
    ToolStep.capture = wrapped
    restoreCapture = () => {
      if (ToolStep.capture === wrapped) ToolStep.capture = capture
    }
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size !== 0) return
    restoreCapture?.()
    restoreCapture = undefined
  }
}
