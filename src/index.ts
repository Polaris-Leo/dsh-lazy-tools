/**
 * dsh-lazy-tools: CodeBuddy-style deferred tool loading for DeepSeek Harness.
 *
 * A pure exposure-control plugin: it keeps deferred tools out of the tool list
 * the MODEL sees, and lets the model re-discover them on demand via
 * `tool_search` (keyword or exact-name lookup) or activate one by name via
 * `defer_execute_tool`. A `tools/pre-execute` listener blocks direct calls to
 * not-yet-loaded deferred tools with a pointer back to the search tools.
 *
 * Hiding uses DSH's per-scope restriction layer: every agent gets
 * its own registry restriction over the inherited tool
 * set. That one view feeds the model-facing declarations, the PTC `tools:sdk`
 * prompt section, and dispatch, so a masked tool is invisible everywhere at
 * once. Restrictions mask INHERITED tools, which is exactly where an agent
 * preset mounts its rows — the preset generation scope is the agent scope's
 * parent — so one call masks preset tools exactly like host or MCP tools. The
 * plugin still never registers, replaces, or shadows a deferred tool; it only
 * masks names it does not own.
 *
 * This plugin does NOT own or implement any deferred tool. Deferred tools are
 * ordinary registry tools; the plugin only observes their schemas in the
 * assembly for discovery. Works with any model/provider — it is purely
 * agent-layer.
 *
 * A **zero-config install is useful out of the box**: the shipped preset defers
 * the long tail and keeps a coding core callable — `read`, `write`, `edit`,
 * `bash`, `glob`, `grep`, `web_search`, `web_fetch`, `ask_user_question`,
 * `skill`, plus the search/execute guards. Configuration is only needed to
 * change that default (CodeBuddy semantics, precedence `noDefer` > `defer`):
 *
 * ```yaml
 * - id: lazy-tools
 *   name: '@nakiripolaris/dsh-lazy-tools'
 *   config:
 *     defer: ['Defer(fetch_*)', 'web_search']
 *     noDefer: ['bash']
 * ```
 *
 * Naming either `defer` or `noDefer` replaces the preset entirely, so
 * `defer: []` keeps its meaning of "defer nothing" — which is also how the
 * mechanism is switched off wholesale.
 *
 * **Auto-tuning** (on by default) additionally derives a **per-project**
 * configuration from that project's own session history: the first session that
 * reports a working directory triggers one scan of the last 30 days of that
 * project's `tool/call` events, and the top 20 tools by use become the active
 * set while everything else is deferred. `defer_execute_tool` arguments count as
 * usage of the tool they activate, so a repeatedly-activated tool promotes
 * itself out of the deferred set. A project with fewer than 200 in-window calls
 * is left untouched rather than tuned on noise, and a ranking that already
 * matches the stored override is not rewritten. Set `autoTune: false` to opt
 * out.
 *
 * When auto-tuning is enabled, **project override > global config**.
 * The `defer`/`noDefer` you write here is the global rule, honored by every
 * project; a project that auto-tuning has measured gets its own override in
 * `~/.dsh/lazy-tools/projects.json`, which replaces the pattern pair for that
 * project only. Hand-written global rules are therefore never clobbered by a
 * scan of some other repository.
 * @module @nakiripolaris/dsh-lazy-tools
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ToolSchema } from '@deepseek-ai/dsh-llm'
import { projectToolSchema } from '@deepseek-ai/dsh-tools'
import z from '@deepseek-ai/schemastery'
import { applyDefaultPreset, isGuardTool, resolveDeferConfig, type LazyToolsConfig } from './config.ts'
import { assignedRoutes, brief, catalogText, localRoute, validRoute, type ToolRoute } from './catalog.ts'
import { ClassificationAgent } from './classifier.ts'
import { STATUS_CHANNEL, ownerOnly, statusHandler, type Batch, type Dashboard, type StatusHost, type ToolRow } from './status.ts'
import { buildTools, type LoadStatus, type ToolsAccess } from './tools.ts'
import { beforeToolCapture, installMask, readCatalog, type DeferMask } from './dsh-registry.ts'
import { autoTune, describeOutcome, resolveAutoTuneOptions } from './autotune.ts'
import { applyProjectOverride, readProjectOverride, readStoreSync } from './project-config.ts'
import { DEFAULT_MIN_SAMPLES, DEFAULT_TOP_N, DEFAULT_WINDOW_DAYS } from './history.ts'
import { trimCatalogHistory, trimToolHistory } from './tool-history.ts'
import { installSkillCatalog } from './skill-catalog.ts'
// Ambient declarations for the optional settings service and the Loader's
// volatile-update event; imported for their types only, never for values.
import './settings.ts'

/** Cordis plugin name. */
export const name = 'lazy-tools'
/** Services required to install a lazy surface on every live agent. */
export const inject = ['agents', 'tools', 'systemPrompt', 'llm']

/** Model-facing discovery and activation tool names. */
export const TOOL_SEARCH_NAME = 'tool_search'
export const DEFER_EXECUTE_TOOL_NAME = 'defer_execute_tool'

/** Plugin config surface (validated by schemastery). */
export interface Config {
  /** Tool names / `Defer(pattern)` entries to defer. Bare names = `Defer(name)`. */
  defer?: string[]
  /** Tool names / `NoDefer(pattern)` entries that must stay active. */
  noDefer?: string[]
  /** Tune and apply project rules from session history. Default true. */
  autoTune?: boolean
  /** Use a sessionless model request for new deferred tool definitions. Opt in. */
  autoClassify?: boolean
  /** Days of history the auto-tune ranking covers. Default 30. */
  autoTuneWindowDays?: number
  /** How many top-ranked tools auto-tune keeps active. Default 20. */
  autoTuneTopN?: number
  /** In-window calls a project needs before auto-tune rewrites anything. Default 200. */
  autoTuneMinSamples?: number
  /** Maximum entries in the initial skill catalog. Zero leaves the host catalog intact. */
  skillCatalogLimit?: number
  /** Re-defer after this many idle turns. Zero keeps activations until policy changes. */
  idleTurns?: number
  /** Shorten stale discovery output and repeated text in the model view. */
  trimToolHistory?: boolean
  /** Reviewed, offline group/topic assignments for the current deployment. */
  toolRoutes?: ToolRoute[]
}

const routeSchema: z<ToolRoute> = z.object({ route: z.string().default(''), names: z.array(z.string()).default([]) })

/**
 * Schemastery validation and defaults for {@link Config}.
 *
 * The tool-pattern and auto-tune fields are `.volatile()`, which is what lets the Web/Desktop settings
 * page edit it: the settings plane projects only volatile fields into its
 * forms, and a volatile write swaps the live Config in place instead of
 * remounting the plugin. Volatility is a projection policy, so it does not by
 * itself make this plugin re-read `config` — see {@link configSnapshot}.
 *
 * The schema is deliberately unannotated: `.volatile()` changes the schema's
 * output type to a reference, so pinning it to `z<Config>` would be a type
 * error and hiding that behind a cast would lose the very distinction
 * {@link LiveConfig} exists to encode.
 */
export const Config = z.object({
  // `default(undefined)` keeps an absent key absent instead of materializing it
  // as the preset, which is what lets apply() tell "unconfigured" from an
  // explicit `defer: []` ("defer nothing"). The cast covers a default the
  // typings do not model; the key is simply absent at runtime.
  //
  // The shipped preset is deliberately NOT spelled as a schema default. A
  // schema default is injected into every configuration the Loader resolves,
  // not just an empty one, so `defer: ['glob']` would silently also gain the
  // preset's `noDefer` core — protecting `glob` instead of deferring it, the
  // exact opposite of what "naming a key replaces the preset" promises. The
  // settings form shows the preset through the client's own resolution instead
  // (see `./client/controller.ts`), which is display-only and cannot alter
  // what the plugin enforces.
  defer: z.array(z.string()).default(undefined as unknown as string[]).volatile(),
  noDefer: z.array(z.string()).default(undefined as unknown as string[]).volatile(),
  autoTune: z.boolean().default(true).volatile(),
  autoClassify: z.boolean().default(false).volatile(),
  autoTuneWindowDays: z.number().default(DEFAULT_WINDOW_DAYS).volatile(),
  autoTuneTopN: z.number().default(DEFAULT_TOP_N).volatile(),
  autoTuneMinSamples: z.number().default(DEFAULT_MIN_SAMPLES).volatile(),
  toolRoutes: z.array(routeSchema).default([]),
  idleTurns: z.number().step(1).min(0).default(1),
  trimToolHistory: z.boolean().default(true),
  skillCatalogLimit: z.number().step(1).min(0).default(0),
})

type MountOptions = 'idleTurns' | 'trimToolHistory' | 'skillCatalogLimit' | 'toolRoutes'

/**
 * Mount options are plain values. The settings fields are live references.
 */
export type LiveConfig = {
  [K in Exclude<keyof Config, MountOptions>]: { get(): Exclude<Config[K], undefined> }
} & Pick<Config, MountOptions>

/** Render one thrown value for a log line. */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Read the plugin's current configuration as plain data.
 *
 * Each field read here is `.volatile()`, so what `apply` receives is
 * a reference object the Loader swaps in place when a settings save
 * commits. Reading `config.defer` directly would hand back a reference, and
 * snapshotting it once at install would freeze the process on its startup
 * configuration — a settings-page save would appear to do nothing until the
 * plugin was remounted. Every consumer in this module goes through this
 * function, which re-reads on each call.
 * @param config - the live config handed to `apply`.
 * @returns the current values as a plain, snapshot-independent object.
 */
function configSnapshot(config: LiveConfig): Config {
  return {
    defer: config.defer.get(),
    noDefer: config.noDefer.get(),
    autoTune: config.autoTune.get(),
    autoTuneWindowDays: config.autoTuneWindowDays.get(),
    autoTuneTopN: config.autoTuneTopN.get(),
    autoTuneMinSamples: config.autoTuneMinSamples.get(),
  }
}

/** One agent's owned tools, catalog, and search state. */
interface AgentState {
  readonly agent: Agent
  /** Every schema the unrestricted registry view offers this scope — deferred ones included. */
  catalog: ToolSchema[]
  /** Catalog names still withheld from the model (patterns minus activations). */
  deferredNames: Set<string>
  /** Last activation or attempted use, by turn, scoped to this policy. */
  activated: Map<string, number>
  /** Tools that expired before this turn, restricted to the reachable pool. */
  expired: Set<string>
  turn: number
  trimPending: boolean
  activationPolicy?: string
  removePreExecute: (() => void) | undefined
  removeSurface: (() => void)[]
  mask: DeferMask | undefined
}

/**
 * Install per-agent lazy tool loading for every current and future agent.
 * @param ctx - plugin context carrying the agent and tool registries.
 * @param config - deferred-tool visibility patterns; every field is a live
 *   volatile reference, so read it through {@link configSnapshot}.
 */
export function apply(ctx: Context, config: LiveConfig): void {
  const states = new Map<Agent, AgentState>()
  const home = ctx.get('profileContext')?.home
  const skillCatalogLimit = config.skillCatalogLimit ?? 0
  const idleTurns = config.idleTurns ?? 1
  const assigned = assignedRoutes(config.toolRoutes)
  const manual = new Set((config.toolRoutes ?? []).filter(rule => validRoute(rule.route)).flatMap(rule => rule.names))
  const batches: Batch[] = []
  let classifier: ClassificationAgent | undefined
  const routeOf = (tool: ToolSchema) => assigned.get(tool.name) ?? classifier?.lookup(tool) ?? localRoute(tool)
  function updateClassifier() {
    if (config.autoClassify.get()) {
      classifier ??= new ClassificationAgent(ctx, home ?? process.env.DSH_HOME, batches)
    } else {
      classifier?.dispose()
      classifier = undefined
    }
  }
  updateClassifier()

  // Profile settings read the union of reachable definitions. Never create
  // an agent, send a prompt or mutate a scope to serve a dashboard poll.
  function dashboard(): Dashboard {
    const rows = new Map<string, ToolRow>()
    function add(tool: ToolSchema, load: ToolRow['load']) {
      const { name } = tool
      if (isGuardTool(name)) return
      const source = manual.has(name) ? 'manual' : assigned.has(name) ? 'builtin'
        : classifier?.lookup(tool) ? 'ai' : 'local'
      const row: ToolRow = {
        name, description: brief(tool.description, 160), load, route: routeOf(tool), source,
        phase: classifier?.phaseOf(tool),
      }
      rows.set(JSON.stringify(row), row)
    }
    for (const state of states.values()) {
      const read = () => readCatalog(ctx.tools, state.agent)
      const { definitions } = state.mask ? state.mask.without(read) : read()
      const visible = new Set(definitions.map(tool => tool.name))
      for (const tool of state.catalog) {
        if (visible.has(tool.name)) add(tool, state.deferredNames.has(tool.name) ? 'deferred'
          : state.activated.has(tool.name) ? 'active' : 'resident')
      }
    }
    if (!states.size) {
      for (const tool of ctx.tools.getAll()) add(projectToolSchema(tool, false), 'registered')
    }
    return {
      enabled: !!classifier, live: !!states.size, batches, tools: [...rows.values()],
      ...(classifier?.summary() ?? {
        progress: { done: 0, running: 0, pending: 0, failed: 0, capacity: 0 },
        revision: '', models: [], retryModels: [], unsaved: 0, busy: false,
      }),
    }
  }
  ctx.inject(['connection', 'webServer', 'settings'], child => {
    const web = child.extend({ webServer: child.get('webServer') })
    const connection = web.get('connection') as StatusHost | undefined
    const handle = statusHandler(dashboard, () => {
      for (const state of states.values()) refresh(state)
    }, op => classifier?.request(op) ?? false)
    connection?.rpc.handle(STATUS_CHANNEL, ownerOnly(handle, () =>
      web.settings.writable === true))
  })

  /**
   * Depth of registry mutations this plugin is performing itself. Every mask
   * swap fires `tools/change`; re-ranking from inside our own swap would loop.
   */
  let muting = 0

  // This plugin ships its own settings page (the browser half in ./client), so
  // it opts out of the settings plane's schema-derived automatic form. Without
  // this the same fields would also appear as a generated form, and a deployment
  // whose page is absent would still list the entry. Registration is optional:
  // a composition without the settings service runs the plugin unchanged, which
  // is why this rides a child inject rather than a hard dependency.
  ctx.inject(['settings'], (child) => {
    child.effect(() => child.settings.configure({ auto: false }, ctx.fiber))
  })

  /**
   * The operator's global configuration; the base for every project.
   *
   * Read fresh on every access rather than captured once, because a settings-page
   * save swaps the volatile Config in place and must take effect without a
   * restart. Deriving it is pure, so re-deriving per request is cheap.
   */
  function globalConfig(): LazyToolsConfig {
    return applyDefaultPreset(configSnapshot(config))
  }

  /** Resolve the active project override, if auto-tuning is enabled. */
  function projectConfigFor(agent: Agent): LazyToolsConfig | undefined {
    const cwd = agent.session?.header.cwd
    if (cwd === undefined || !config.autoTune.get()) return undefined
    return projectConfigs.get(cwd)
  }

  /**
   * Saved per-project configurations, keyed by the session's
   * absolute working directory. An entry is present only for a project that has
   * an override on disk; every other project resolves to the global config.
   *
   * The store is read once at install so the first request of a session already
   * honors an existing override. A project tuned later in this same process is
   * refreshed after its write lands, so the new patterns take effect from the
   * next request rather than needing a restart.
   */
  const projectConfigs = new Map<string, LazyToolsConfig>()

  /**
   * Load every project override before the first session can be created. This
   * runs synchronously at install so an existing override is already in force
   * for a session's very first request — a partial read on the request path
   * would silently fall back to the global configuration instead.
   *
   * A missing or unreadable store is not an error: it just means every project
   * uses the global configuration.
   */
  try {
    const store = readStoreSync(home)
    for (const [cwd, override] of Object.entries(store.projects)) {
      projectConfigs.set(cwd, applyProjectOverride(globalConfig(), override))
    }
  } catch (error: unknown) {
    ctx.logger.warn(`lazy-tools: could not read project overrides (${errorMessage(error)}); using the global configuration`)
  }

  /**
   * Projects already tuned by this process. Auto-tuning runs at most once per
   * project: the first session that reports a working directory supplies the
   * project, and later sessions — including a `cwd` change — are not re-mined.
   * Keep pending scans so the live switch can cancel them, and keep completed
   * entries to avoid scanning the same project again in this process.
   */
  const tunedProjects = new Map<string, { controller: AbortController; pending: boolean }>()

  function cancelPendingTuning(): void {
    for (const [cwd, attempt] of tunedProjects) {
      if (!attempt.pending) continue
      tunedProjects.delete(cwd)
      attempt.controller.abort()
    }
  }

  /**
   * Mine one project's history and persist the resulting per-project override.
   *
   * Auto-tuning is a background optimization on the startup path, so every
   * failure is contained: it is logged and the project keeps using the global
   * configuration.
   * @param cwd - the project working directory reported by a session.
   */
  function tuneProject(cwd: string): void {
    const existing = tunedProjects.get(cwd)
    if (existing !== undefined) return
    // Resolve the window/top-N policy once per scan: a settings edit mid-scan
    // should not give one project's ranking two different bounds.
    const controller = new AbortController()
    const attempt = { controller, pending: true }
    tunedProjects.set(cwd, attempt)
    const { signal } = controller
    const options = { ...resolveAutoTuneOptions(configSnapshot(config), home), signal }
    void (async () => {
      try {
        const outcome = await autoTune(ctx, cwd, options)
        ctx.logger.info(describeOutcome(outcome, options.topN))
        if (signal.aborted || !config.autoTune.get() || outcome.kind !== 'applied') return
        // Re-read so the override this scan just wrote takes effect without a
        // restart, and re-rank every agent already sitting in this project.
        const override = await readProjectOverride(cwd, home)
        if (signal.aborted || !config.autoTune.get() || override === undefined) return
        projectConfigs.set(cwd, applyProjectOverride(globalConfig(), override))
        for (const state of states.values()) {
          if (state.agent.session?.header.cwd !== cwd) continue
          try {
            refresh(state)
          } catch (error: unknown) {
            ctx.logger.warn(`lazy-tools: re-rank after auto-tune failed (${errorMessage(error)}); keeping the previous catalog`)
          }
        }
      } catch (error: unknown) {
        ctx.logger.warn(`lazy-tools: auto-tune failed (${errorMessage(error)}); keeping the current configuration`)
      } finally {
        attempt.pending = false
      }
    })()
  }

  /** Start auto-tuning for one agent's project, once per project. */
  function tuneForAgent(agent: Agent): void {
    if (!config.autoTune.get()) return
    const cwd = agent.session?.header.cwd
    if (cwd !== undefined) tuneProject(cwd)
  }

  /** Install the replacement before disposing the last effective mask. */
  function replaceMask(state: AgentState, deferred: Set<string>): void {
    if (deferred.size === state.deferredNames.size
      && [...deferred].every((name) => state.deferredNames.has(name))) return

    muting += 1
    try {
      const previous = state.mask
      const replacement = deferred.size === 0 ? undefined : installMask(state.agent, deferred)
      state.mask = replacement
      state.deferredNames = deferred
      previous?.dispose()
    } finally {
      muting -= 1
    }
  }

  /** Read and rank a complete catalog before committing the new tool surface. */
  function refresh(state: AgentState): void {
    muting += 1
    try {
      const read = () => readCatalog(ctx.tools, state.agent)
      const { definitions, inherited } = state.mask === undefined ? read() : state.mask.without(read)
      const catalog = definitions.map((definition) => projectToolSchema(definition, false))
      const project = projectConfigFor(state.agent)
      const rules = project ?? globalConfig()
      const activationPolicy = JSON.stringify([project !== undefined, rules.defer, rules.noDefer])
      const keepActivations = activationPolicy === state.activationPolicy
      const active = new Map<string, number>()
      const expired = new Set<string>()
      const deferred = new Set<string>()
      // Chat and other allowlisted roots can exclude discovery on purpose.
      if (catalog.some(({ name }) => name === TOOL_SEARCH_NAME)) {
        const { deferNames } = resolveDeferConfig(catalog.map(({ name }) => name), rules)
        for (const { name, guidance } of definitions) {
          // MCP loader names may be hashed. Their guidance section identifies them.
          const isMcpLoader = /^mcp:.+:tools$/.test(guidance?.section ?? '')
          if (!deferNames.has(name) || !inherited.has(name) || isMcpLoader) continue
          const last = keepActivations ? state.activated.get(name) : undefined
          if (last !== undefined && (!idleTurns || state.turn - last <= idleTurns)) active.set(name, last)
          else deferred.add(name)
          if (keepActivations && deferred.has(name) && (last !== undefined || state.expired.has(name))) {
            expired.add(name)
          }
        }
      }
      replaceMask(state, deferred)
      state.activated = active
      state.expired = expired
      state.activationPolicy = activationPolicy
      state.catalog = catalog
      if (classifier) {
        try {
          classifier.observe(state.agent, catalog.filter(tool => !assigned.has(tool.name)
            && (deferred.has(tool.name) || state.activated.has(tool.name))))
        } catch {
          classifier.remove(state.agent)
          ctx.logger.warn('lazy-tools: no classification route, using local groups')
        }
      }
    } finally {
      muting -= 1
    }
  }

  /** Build the per-agent {@link ToolsAccess} the two tools consume. */
  function buildAccess(state: AgentState): ToolsAccess {
    return {
      // AgentToolRegistry.set() can change the reachable set silently (e.g. Office).
      // Re-read the scoped registry once per discovery call, before any activation.
      refresh: () => refresh(state),
      routeOf,
      get catalog() { return state.catalog },
      get deferredNames() { return state.deferredNames },
      get activated() { return state.activated },
      activate(names) {
        const statuses = new Map<string, LoadStatus>()
        const known = new Set(state.catalog.map((schema) => schema.name))
        const deferred = new Set(state.deferredNames)
        const activated: string[] = []
        for (const name of names) {
          if (!known.has(name)) {
            statuses.set(name, 'not_found')
            continue
          }
          if (deferred.delete(name)) {
            activated.push(name)
            statuses.set(name, 'loaded')
            continue
          }
          if (state.activated.has(name)) activated.push(name)
          statuses.set(name, 'already_loaded')
        }
        // Dropping names from the deferred set is a mask edit, not a re-rank:
        // the catalog and the patterns are unchanged.
        replaceMask(state, deferred)
        for (const name of activated) {
          state.activated.set(name, state.turn)
          state.expired.delete(name)
        }
        return statuses
      },
    }
  }

  /** Attach search/execute tools and the call guard to one live agent. */
  function install(agent: Agent): void {
    if (states.has(agent)) return
    const state: AgentState = {
      agent,
      catalog: [],
      deferredNames: new Set(),
      activated: new Map(),
      expired: new Set(),
      turn: 0,
      trimPending: false,
      removePreExecute: undefined,
      removeSurface: [],
      mask: undefined,
    }
    states.set(agent, state)
    try {
      const access = buildAccess(state)
      const tools = buildTools(access)
      state.removeSurface.push(agent.ctx.tools.register(tools.toolSearch))
      state.removeSurface.push(agent.ctx.tools.register(tools.deferExecuteTool))
      state.removeSurface.push(agent.ctx.on('session/event', (session, event) => {
        if (session !== agent.session) return
        if (event.type === 'turn/start') {
          state.turn = event.data.turn
          state.trimPending = config.trimToolHistory !== false
        }
        if (event.type === 'step/start' && event.data.step === 1 && config.trimToolHistory !== false
          && (state.activated.size || state.deferredNames.size)) {
          // Session publication is not reentrant. Wait for it to finish and
          // skip cleanup if the step has already progressed or been closed.
          queueMicrotask(() => {
            if (states.get(agent) !== state || session.seq !== event.seq + 1) return
            try { trimCatalogHistory(ctx, session, event.data, state.expired) } catch {
              ctx.logger.warn('lazy-tools: skipping catalog cleanup for this turn')
            }
          })
        }
        if (!classifier || event.type !== 'turn/end') return
        const turn = event.data.turn
        // Re-read after the host finishes committing the turn. A tool may have
        // appeared during the final dispatch without firing tools/change.
        setImmediate(() => {
          if (!classifier || states.get(agent) !== state || state.turn !== turn || agent.status !== 'idle') return
          try { refresh(state) } catch {
            ctx.logger.warn('lazy-tools: could not reconcile tools after turn')
          }
        })
      }))
      let task = ''
      state.removeSurface.push(agent.ctx.on('agent/inbox/claimed', ({ agent: current, message }) => {
        if (current !== agent || message.source.kind !== 'user') return
        const text = message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join(' ')
        // Long attachments often precede the actual request. Keep both ends
        // within the same local ranking budget, without changing the message.
        task = text.length <= 2048 ? text : text.slice(0, 1024) + ' ' + text.slice(-1023)
      }))
      state.removeSurface.push(agent.ctx.systemPrompt.context({
        name: 'lazy-tools:catalog',
        order: 5001,
        interpolate: false,
        text: ({ scope }) => {
          if (scope !== agent || !state.catalog.some(tool => tool.name === TOOL_SEARCH_NAME)) return ''
          const pool = state.catalog.filter(tool => state.deferredNames.has(tool.name) || state.activated.has(tool.name))
          return catalogText(pool, task, routeOf, state.expired, state.catalog)
        },
      }))
      if (Number.isSafeInteger(skillCatalogLimit) && skillCatalogLimit > 0) {
        state.removeSurface.push(installSkillCatalog(ctx, agent, skillCatalogLimit))
      }
      try {
        refresh(state)
      } catch (error: unknown) {
        // The preset may still be mounting the agent's root registry.
        ctx.logger.warn(`lazy-tools: could not read the initial tool catalog (${errorMessage(error)})`)
      }
      // Block direct calls to not-yet-loaded deferred tools with a hint.
      state.removePreExecute = agent.ctx.on('tools/pre-execute', (exec, next) => {
        const toolName = exec.name
        if (isGuardTool(toolName)) return next()
        if (exec.agent === agent && state.activated.has(toolName)) state.activated.set(toolName, state.turn)
        if (state.deferredNames.has(toolName)) {
          return Promise.resolve({
            kind: 'deny',
            reason: `Tool "${toolName}" is deferred and not yet loaded. Call tool_search with tool_names: ["${toolName}"] first, or use defer_execute_tool to activate it.`,
          })
        }
        return next()
      })
    } catch (error: unknown) {
      states.delete(agent)
      classifier?.remove(agent)
      for (const remove of state.removeSurface) remove()
      state.removePreExecute?.()
      state.mask?.dispose()
      throw error
    }
  }

  /** Lift every registration owned for one exact agent. */
  function uninstall(agent: Agent): void {
    const state = states.get(agent)
    if (state === undefined) return
    states.delete(agent)
    classifier?.remove(agent)
    for (const remove of state.removeSurface) remove()
    state.removePreExecute?.()
    state.mask?.dispose()
  }

  ctx.effect(() => beforeToolCapture((agent) => {
    const state = states.get(agent)
    // A failed retry stops capture. The loop must not send a tool surface
    // that we could not reconcile with the registry.
    // Conditional registries (e.g. Office) can change without tools/change.
    if (!state) return
    if (muting > 0) throw new Error('lazy-tools: cannot capture tools while a registry update is in progress')
    refresh(state)
    // Never append replacements reentrantly from a session/event listener.
    if (state.trimPending) {
      state.trimPending = false
      if (state.activated.size || state.deferredNames.size) {
        try { trimToolHistory(ctx, agent.session, state.turn) } catch {
          ctx.logger.warn('lazy-tools: skipping history cleanup for this turn')
        }
      }
    }
  }), 'lazy-tools: refresh before tool capture')
  ctx.on('agent/created', ({ agent }) => {
    install(agent)
    tuneForAgent(agent)
  })
  ctx.on('agent/disposed', ({ agent }) => { uninstall(agent) })
  // Keep the mask and the search catalog current between requests — a tool
  // mounted by a preset or an MCP server does not wait for the next request.
  // Our own mask swaps fire this event too; `muting` keeps them from re-entering.
  // A failure here must not break the registry mutation that notified us.
  ctx.on('tools/change', () => {
    if (muting > 0) return
    for (const state of states.values()) {
      try {
        refresh(state)
      } catch (error: unknown) {
        ctx.logger.warn(`lazy-tools: re-rank failed (${errorMessage(error)}); keeping the previous catalog`)
      }
    }
  })
  // A settings-page save commits new values into this plugin's volatile config
  // and announces the changed paths here. Re-rank every live agent so the new
  // patterns take effect on the next request instead of the next restart.
  // `volatile-update` carries only the paths whose value actually moved, so a
  // no-op save does not churn the catalog.
  ctx.on('loader/volatile-update', () => {
    updateClassifier()
    if (!config.autoTune.get()) cancelPendingTuning()
    if (muting > 0) return
    for (const state of states.values()) {
      try {
        refresh(state)
      } catch (error: unknown) {
        ctx.logger.warn(`lazy-tools: re-rank after a configuration change failed (${errorMessage(error)}); keeping the previous catalog`)
      }
      tuneForAgent(state.agent)
    }
  })
  for (const agent of ctx.agents.list()) {
    install(agent)
    tuneForAgent(agent)
  }
  ctx.effect(() => () => {
    classifier?.dispose()
    cancelPendingTuning()
    for (const agent of states.keys()) uninstall(agent)
  }, 'lazy-tools: per-agent registrations')
}
