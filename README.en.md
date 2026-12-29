<div align="center">

# dsh-lazy-tools

**CodeBuddy-style deferred tool loading for DeepSeek Harness.**

A `tool_search` + `defer_execute_tool` overlay that keeps tool schemas out of
the model's context until they are actually needed.

*Load tools on demand and leave more context for conversation, code and evidence*

[![CI](https://github.com/Polaris-Leo/dsh-lazy-tools/actions/workflows/ci.yml/badge.svg)](https://github.com/Polaris-Leo/dsh-lazy-tools/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%5E22.19.0%20%7C%7C%20%3E%3D24.0.0-brightgreen)](package.json)

[中文](README.md)

</div>

---

> This project is a community fork of [studyzy/dsh-lazy-tools](https://github.com/studyzy/dsh-lazy-tools),
> maintained by Polaris-Leo and published on npm as **`@nakiripolaris/dsh-lazy-tools`**. The
> original design and copyright remain with the upstream author; see
> [LICENSE](LICENSE).

## What it does

Most coding agents put the JSON Schema of *every* available tool into the
prompt — even tools the model never ends up using. `dsh-lazy-tools` flips that
model around: tools are **deferred** by default and only enter the context
when the model asks for them.

**Works out of the box, zero configuration**: the long tail is deferred while a
coding core stays available (`read`, `write`, `edit`, `bash`, `glob`, `grep`,
`web_search`, `web_fetch`, `ask_user_question`, `skill` — see
[Defaults](#defaults)). That core is a starting point: with auto-tuning on, the
plugin measures real usage per project and keeps each project's most-used tools
active while deferring the rest, so every project converges on the set that fits
it.

The default preset keeps official tools and selected integrations active.
For a maximum-deferral test in an isolated profile, set `defer: ['Defer(*)']`,
`noDefer: []` and `autoTune: false`. This adds a step for commonly used tools.
Deferral works with `autoClassify` off. Use `list: true` to compare candidates.
A large `top_k` or multiple queries can load many definitions into later requests.

The model's tool list carries full schemas for resident and activated tools.
The DSH runtime index is capped at 300 UTF-16 code units. Up to four
on-demand tools appear with exact names and summaries of up to 60 characters
if all rows fit. Larger indexes show groups and up to three candidate names. More than six groups omit counts.
For up to three groups, the index keeps short keywords and at most one name, skipping ties.

Browse with `tool_search({group:"/"})`, then `group:"files"`. Groups with more
than five tools and multiple topics first show paths like `files/search`.
Pass that path as the group to see tools, status and required input names.
Small or single-topic groups skip the intermediate step. Group pages hold
five items. A group name cannot activate a tool. Search by capability or
activate an exact name to skip browsing. Each query loads the top match by
default. Previews return up to five matches per query. Set `top_k` to override.

For example, to read the output of a background job, preview descriptions and
required inputs with `tool_search({list:true, queries:["background job output"]})`
or browse `tool_search({list:true, group:"jobs"})`. Once the name is known,
activate it directly with e.g. `defer_execute_tool({toolName:"queue_log"})`.
Use its actual declaration on the next step. Activation alone does not run it.

The plugin adds a DSH restriction for each agent. Native mode declares tools
directly. PTC mode declares program bindings in the `run_code` SDK section.
The search catalog uses the current agent's tools and respects other host
restrictions.

This is a **pure exposure-control layer**:

- The host or plugin that registers a deferred tool remains responsible for its definition and execution.
- Deferred tools are ordinary registry tools (host composition, agent preset,
  third-party/MCP tools); this plugin only observes their `name` /
  `description` / `parameters` in the agent’s registry for discovery.
- The model uses `tool_search` to discover tools and either guard to activate
  them. The model then calls the activated tool directly.

Because it is implemented purely at the agent layer, it works with **any model
and any provider** (DeepSeek, OpenAI, Anthropic, Gemini, …) and does not depend
on provider-native deferred-tool protocols such as Anthropic `tool_reference`
or OpenAI's deferred-tool input items.

Both discovery tools respect agent restrictions. Workers without search can call allowed tools on the first step. Mnemon checks the parent before scheduling idle review, so blanket deferral (`Defer(*)`, including auto-tuning) keeps permitted `mnemon_runtime_memory`, `mnemon_document_search`, `mnemon_document_create` and the `mnemon_subagent_result` admission check available. Targeted deferrals such as `mnemon_*` still apply and may prevent idle review.

## Features

- 🔍 **On-demand discovery** — `tool_search({ list: true })` browses the current
  agent's catalog without activating tools. Use exact names (`tool_names`) or
  keywords (`queries`, Chinese and English) to find and activate matches.
- ⚡ **Lazy activation** — matched tools are recorded in the agent's activation
  set and become directly callable from the next model request.
- ⚡ **Activate by name** — `defer_execute_tool` activates a known tool by its
  exact name.
- 🧭 **Scoped restrictions** — defer rules compose with DSH's other
  `restrict` calls.
- 🎛️ **Flexible configuration** — CodeBuddy-style `Defer(...)` / `NoDefer(...)`
  patterns with `*` wildcards.
- 🛡️ **Self-safe guards** — `tool_search` and `defer_execute_tool` are
  registered on the agent's own scope and never deferred, and the reserved
  `run_code` transport is pinned the same way, so `Defer(*)` cannot lock the
  system out.
- 📊 **Per-project auto-tuning** — the first session to report a working
  directory scans that project's last 30 days of session history and ranks tools
  by `tool/call` frequency, keeping the top 20 active and deferring the rest.
- 🗂️ **Global + per-project layers** — the global `defer`/`noDefer` you write
  applies to every project; auto-tuning records its result in a separate
  per-project store that overrides the global rules for that project only.
  A saved project ranking takes precedence only while auto-tuning is enabled.
  Global settings stay as configured.

## Installation

DSH 0.4 timeline tools stay visible by default. Explicit defer rules still take precedence.

The current source supports **DeepSeek Harness `>=0.4.0-rc.1 <0.5.0-0`**.
Tool hiding and activation were tested in native and PTC modes on 0.4.0-rc.1. Test fixtures simulate a Chat-style allowlist and the registration
of an MCP-style loader and its agent-scoped tools.

Install from [npm](https://www.npmjs.com/package/@nakiripolaris/dsh-lazy-tools).
Use the profile name that matches your installation.

```bash
dsh plugin --profile web add @nakiripolaris/dsh-lazy-tools@0.5.7
```

Build and link the plugin from your local checkout:

```bash
pnpm install --frozen-lockfile
pnpm run build
dsh plugin --profile web add "link:$(pwd)"
```

Restart the profile after installation. In PTC mode, call
`tools.tool_search(...)` or `tools.defer_execute_tool(...)` through
`run_code`. Modes whose registry excludes discovery tools, such as Chat,
retain the host's tool list. DSH's MCP loaders and the tools they have
already loaded into the current agent remain callable.

## Configuration

The default active set includes rc.4 tools such as `workflow` and `cordis_inspect`. Discovery refreshes the current agent scope before every search or activation, including Office tools exposed after skill loading.

**No configuration is required**: with no `config` at all the plugin runs its
built-in preset, which is what you get right after installing it.

### Defaults

| | Contents |
|---|---|
| Deferred | `Defer(*)` — everything but the guards, discovered on demand via `tool_search` |
| Always available | `read`, `write`, `edit`, `bash`, `glob`, `grep`, `web_search`, `web_fetch`, `ask_user_question`, `skill` |
| Guards (never deferred) | `tool_search`, `defer_execute_tool`, `run_code` |

> That table is the **global default** — where every project starts before it has
> been auto-tuned. With auto-tuning on (the default), a project that accumulates
> enough history is overridden by its own measured ranking; see Configuration
> layers and Per-project auto-tuning below. Set `autoTune: false` to keep every
> project on the global rules. The switch applies to open sessions, and saved
> project rankings take effect again when auto-tuning is re-enabled.

An explicit `noDefer` replaces the default active set. Setting only `defer`
keeps the defaults except for explicitly named tools. For example, `defer: []`
defers nothing, and `defer: ['glob']` defers only `glob`.

Configure only to change that default. Configuration lives in the plugin's
`config` field in the profile's `cordis.patch.yml` (the user patch layer), using
CodeBuddy-style syntax:

```yaml
- id: lazy-tools
  name: '@nakiripolaris/dsh-lazy-tools'
  config:
    defer: ['glob', 'web_search', 'Defer(fetch_*)']
    noDefer: ['bash']
```

| Key | Type | Default | Description |
|---|---|---|---|
| `defer` | `string[]` | see Defaults | Tool names or `Defer(pattern)` entries to defer. Bare names are equivalent to `Defer(name)`. `*` is the only wildcard — `Defer(*)` defers everything except the guard tools. |
| `noDefer` | `string[]` | see Defaults | Tool names or `NoDefer(pattern)` entries that must stay directly callable. Bare names are equivalent to `NoDefer(name)`. **Always wins over `defer`.** |
| `autoClassify` | `boolean` | `false` | Use the current model to classify unfamiliar deferred tools in the background. Uses extra tokens. Takes effect on save. |
| `autoTune` | `boolean` | `true` | Whether to derive and apply `defer`/`noDefer` from project session history. See Per-project auto-tuning. |
| `autoTuneWindowDays` | `number` | `30` | Length of the history window in days. |
| `autoTuneTopN` | `number` | `20` | How many of the most-used tools stay active. |
| `autoTuneMinSamples` | `number` | `200` | In-window calls required before the configuration may be rewritten. |
| `toolRoutes` | route array | `[]` | Manual routes for browsing and keyword ranking. Restart the profile to apply. |
| `idleTurns` | nonnegative integer | `1` | Idle turns before an activated tool expires. Set to `0` to disable expiry. |
| `trimToolHistory` | boolean | `true` | Trim old lookups, duplicate long text, superseded catalogs and closed tool updates. |
| `skillCatalogLimit` | nonnegative integer | `0` | Maximum entries in the compact skill catalog. `0` keeps the DSH catalog. |

Modifiers are case-insensitive (`defer(bash)` ≡ `Defer(bash)`). Precedence
(highest first): `noDefer` > `defer`.

> **Want to switch deferring off entirely?** Write `defer: []`. No separate switch
> is needed — an empty list already says "defer nothing", and a second boolean
> could only ever contradict it.

### Tools and history in long sessions

Restart the profile to apply these options. By default, a tool activated or used in turn 1 is still available throughout turn 2. Without another activation or attempted use in turn 2, its native declaration and PTC binding expire before turn 3. Multiple model steps in one turn share that clock. Resident tools, host permissions and other agents are unaffected.

Expired tools remain searchable within the current scope. Relevant candidates show a reload hint. Search with `tool_search({queries:["search files"]})` or activate a known name with `defer_execute_tool({toolName:"glob"})`. Use the current schema on the next step. Removed or denied tools cannot be restored by discovery.

For explicitly deprecated aliases with a visible replacement and the same parameter schema, ordinary searches prefer the current name. Exact legacy names remain usable under their own permissions. Group listings keep both names. Candidate ranking samples both ends of long messages and leaves the original text intact.

With deferral active and a host token meter, cleanup folds superseded catalog snapshots only when the format is recognized and all other context sections match. It keeps the latest snapshot and changes in the environment. It pairs single-tool additions and removals for expired tools, leaving open, mixed and current-turn updates intact.

For tool results, cleanup preserves the current and previous turns. It shortens older verbose discovery receipts. For other tools it folds only identical successful single-block text of at least 512 UTF-16 code units from the same tool, keeping the newest full copy. Unique business results, failures, images and mixed content are left intact. The original events remain in the session log. Turning cleanup off prevents future replacements and leaves earlier projections in place.

### On-demand skill discovery

For profiles with many skills, set `skillCatalogLimit: 4` in the `lazy-tools`
config and restart the profile. The catalog shows the first four entries in DSH
order, with descriptions capped at 120 characters. The model can use
`skill_search` to find up to five matching model-invocable skills in the session,
then use the native `skill` tool to load the instructions. Users can still invoke
a skill with `/name`. The DSH catalog is used when either tool is unavailable in
the current scope or DSH reports incomplete skill discovery.

Both `tool_search` and `skill_search` accept continuous Chinese phrases such as
`文件搜索` and mixed Chinese and English queries. Exact names take priority.

Set this option in `cordis.patch.yml`. Use fresh sessions to compare input sizes,
since existing catalogs remain in session history.

### Configuring it in the UI

Web and Desktop also ship a visual page, so none of this needs hand-written YAML:
open **Settings → Plugins** and take **either** route —

- the **Lazy tools** card in the **Official plugins** group, the same placement
  the **Subagent** plugin uses; or
- the **`@nakiripolaris/dsh-lazy-tools`** package card in the **Installed** group,
  where the configuration form sits above the parts list.

Both routes render the **same form over the same draft**: an edit on one is
visible on the other, and a save is a single write.

> Why two routes: this plugin is a **profile dependency** (a `link:` entry), so
> the Plugins page lists it as an installed *package* — with a package card —
> *and* as an official plugin with a configuration card. **Subagent** never hits
> this because the app supplies it (not installed), so it gets no package card at
> all. Both are registered so that whichever card you open can be configured.

The page has seven editable fields. `defer` and `noDefer` are
**comma-separated** boxes (for example `Defer(*), web_fetch, glob`); newlines work
too, and the two may be mixed. Leaving one empty clears the key and restores the
value the composition layer supplies, rather than writing an empty array.
`autoTune` and `autoClassify` are switches. The remaining three are number inputs. Nothing is written
until you press **Save**; leaving the page drops the draft.

While the pattern pair is unconfigured, the `defer` and `noDefer` boxes show the
**shipped preset that is actually in force** (`Defer(*)` plus the callable core)
instead of sitting empty. They are not marked as overridden, since a preset is not
something you chose — so what you read is what the plugin enforces.

> **Want to switch deferring off entirely?** Clear the `defer` box and save (the
> same thing as `defer: []`).

> Why commas rather than one-entry-per-line: DSH's shared `SettingsValueField`
> renders a single-line `<input type="text">`, and the browser strips newlines from
> a rendered value. With newline separation, `bash, read` displayed as `bashread`
> and was written back as **one** tool name, corrupting the list.

A save writes the plugin's `config` in the profile patch — the **global** layer.
Per-project overrides stay under the tuner's control in
`~/.dsh/lazy-tools/projects.json` and are never rewritten from the UI. The change
takes effect **immediately**, with no restart: the plugin re-resolves its patterns
from the live configuration on every request, and a save triggers a re-rank so the
very next request uses the new rules.

> The page comes from the plugin's own browser half (`dsh.client` declaration plus
> `lib/client.js`) and appears only while the Host has the plugin loaded. A
> headless composition has no page and shows no card.

## Configuration layers: global + per-project

Configuration resolves in two layers. When auto-tuning is enabled, **project override > global**.

| Layer | Stored in | Written by | Applies to |
|---|---|---|---|
| **Global** | `config.defer` / `config.noDefer` in the profile's `cordis.patch.yml` | you, by hand | every project |
| **Per-project** | `~/.dsh/lazy-tools/projects.json` | the history scan | that project only |

A generated entry also records `tunedAt` (its last refresh), `sampleCalls` (the
invocations the ranking was built from), and `sessions` (how many contributed),
so you can judge how fresh and how well-supported that configuration is.

An enabled auto-tuner uses a project's saved entry when available. The global
configuration applies otherwise. **Auto-tuning writes only the
per-project store and never touches your global configuration**, so working
across many repositories cannot let one project's scan clobber the rules you
wrote by hand.

What `projects.json` looks like (keys are absolute project paths):

```json
{
  "version": 1,
  "projects": {
    "/Users/me/Code/api": {
      "defer": ["Defer(*)"],
      "noDefer": ["bash", "edit", "read"],
      "tunedAt": 1790000000000,
      "sampleCalls": 412,
      "sessions": 6
    }
  }
}
```

A project entry **replaces** the `defer`/`noDefer` pair rather than merging it:
otherwise a global `Defer(git_*)` would keep applying inside that project and a
tool would be deferred by both rules with no way to re-enable it per project.
Global knobs unrelated to the pattern pair (the `autoTune*` settings) are still
inherited.

> To clear one project's auto-tuning, delete its entry from `projects.json` (or
> the whole file). That project immediately falls back to the global config.

## Per-project auto-tuning

When enabled (the default), the plugin learns from real usage **per project**:
the first session to report a working directory triggers one scan of that
project's last 30 days of session history, producing that project's entry.

**What it counts**

- The data is DSH's own persisted session logs
  (`~/.dsh/sessions/<project-dir>/`). Every `tool/call` event records one
  invocation.
- **A `defer_execute_tool` call counts toward the tool it activates** — a model
  repeatedly reaching for a deferred tool is exactly the signal that it should
  not have been deferred, so that tool promotes itself to always-active.
- Tools are ranked by in-window call count (ties broken by name), the top
  `autoTuneTopN` become `noDefer`, and `defer: ['Defer(*)']` defers the rest.

**Three safety rails**

- **Refreshed at most once a day.** Each entry records `tunedAt`, the time of its
  last refresh. Starting again on the same **local calendar day** reuses the
  entry as-is and **skips the scan entirely** — no history read, no write. A
  refresh happens only after the local midnight passes, not after 24 hours
  elapse.
- **A small sample never rewrites anything.** Below `autoTuneMinSamples`
  (200 by default) in-window calls the plugin only logs its finding and leaves
  the project on the global configuration, so noise cannot overwrite your rules.
- **Only its own file is written** — `~/.dsh/lazy-tools/projects.json`, never the
  profile configuration.

The rule is a calendar day rather than a rolling 24 hours because the ranking
window itself is day-granular: refreshing at 23:00 yesterday and starting again
at 08:00 today is only nine hours, but the data window has already advanced by a
day, so re-scanning is meaningful. Comparison uses local date components rather
than a timestamp difference, so it stays correct on DST transition days (where a
local day is 23 or 25 hours long).

When a scan finds the ranking unchanged, only the `tunedAt` stamp is advanced
and `defer`/`noDefer` are left as they were — which also throttles the rest of
that day.

The store is read **synchronously** at plugin install, so a session's very first
request already honors an existing override. When a scan completes for a project
in this process, that project's agents are re-ranked immediately, with no
restart. Each project is tuned at most once per process (memoized, including
concurrent de-duplication); writes are atomic replacements and two projects
tuning at once cannot lose each other's entries. Any failure is contained in the
background task, so session startup is never affected.

```yaml
# Adjust the tuning parameters
config:
  autoTuneTopN: 12          # keep only the 12 most-used tools active
  autoTuneWindowDays: 60    # rank over 60 days of history
  autoTuneMinSamples: 50    # let small projects tune too
```

```yaml
# Turn auto-tuning off entirely and use only your global configuration
config:
  autoTune: false
```

```yaml
# Typical setup: one conservative global rule, refined per project by the scan
config:
  defer: ['Defer(*)']
  noDefer: ['bash', 'read', 'edit', 'write']
```

### Examples

```yaml
# Replace the default core with bash only (everything else stays deferred)
config:
  noDefer: ['bash']
```

```yaml
# Defer just these two and keep everything else visible
config:
  defer: ['glob', 'web_search']
```

```yaml
# Defer every fetch_* / web_* tool, keep bash always available
config:
  defer: ['Defer(fetch_*)', 'Defer(web_*)']
  noDefer: ['bash']
```

```yaml
# Defer everything except the guard pair (tool_search / defer_execute_tool)
config:
  defer: ['Defer(*)']
```

```yaml
# Defer everything but keep a small always-on core (noDefer wins over Defer(*))
config:
  defer: ['Defer(*)']
  noDefer: ['read', 'write', 'edit', 'bash']
```

```yaml
# Defer the MCP gateway tools by prefix
config:
  defer: ['mcp*']
```

## How it works

| Component | Role |
|---|---|
| `tool_search` | `{ list: true }` browses the current catalog in name order without activating tools. Each page shows up to 10 names, descriptions, required inputs and statuses. With `list:true`, filter by `group`, `queries` or `tool_names` without activating. Keep filters when paging. Pass the returned `nextAfter` as `after` for the next page. Outside browse mode, `queries` searches deferred tools in Chinese or English and activates matches. `tool_names` activates exact names. Previews show up to 10 descriptions capped at 120 characters. Activation displays names, statuses and essential hints. Full schemas follow in the next request. |
| `defer_execute_tool` | Activates a deferred tool by exact name so the model can call it directly. Useful for activating a tool the model already knows about. |
| Hiding | A DSH scope restriction removes inactive inherited tools from native declarations and PTC bindings. |
| Interception | At dispatch, DSH rejects tools that the current model step did not declare. |
| Activation | Matched tools are recorded in the agent's activation set and appear in the tool list — directly callable — from the next model request. |
| Resolving the effective config | When auto-tuning is enabled, a saved project ranking for the agent's `cwd` overrides the global rules. Otherwise, the global rules apply. Saved rankings are read during installation and can apply on the first request. |
| Auto-tuning | On session start (at most once per project per day) scans that project's history in the background, writes the top-ranked tools to the per-project store, and immediately re-ranks that project's agents. |

### Background classification

Enable **Classify tools in the background** and save, or set `autoClassify: true`.
The default is off. Only deferred tools in a live agent's scope qualify.
Reviewed built-ins and manual `toolRoutes` take priority. Search and local
groups work immediately. Registration changes coalesce for about 100 ms.
The worker takes up to eight definitions at a time from idle agents and
rechecks the catalog after each turn, including interruptions. Group browsing includes both resident and deferred tools in scope, excluding internal guards.

Check that the active model may receive tool names, shortened descriptions
and up to 12 parameter names, types, required flags and descriptions.
Requests have no chat history, argument values, defaults, results or tool
access. Routes inform browsing and keyword ranking. If the adapter offers `off`, the worker disables reasoning for that request and caps output at 512 tokens.
Otherwise it prefers an advertised `minimal` or `low` effort and keeps the 4096-token cap.
Batch history distinguishes request failures, timeouts, truncated or empty output,
missing IDs and invalid classifications. Only valid routes with matching IDs from
completed responses are used. Retries send only unresolved definitions and omit prior replies.

### Manage classification in plugin settings

Open **Plugins → Tool catalog** to search and filter entries. The entry count follows the filters. Choose **Lazy tools settings** to open the package settings. The existing Lazy tools card and package settings still show the same panel and share one settings draft. The catalog adds nothing to chat messages, system prompts or tool definitions.

- Expand the **tool catalog** by group and topic. Search names, descriptions or paths and filter by built-in, manual, AI or local origin. The tool count uses distinct names. Agents with different routes or load states can show separate rows for one name. Without an agent, the panel lists registered tools without creating a session. Only the DSH owner can view the panel. Actions also require writable settings.
- **AI classification** counts eligible definitions per model across live agents. Built-in, manual and resident tools are excluded. Work waits for an available model. The latest 30 batches since startup include time, model, duration, counts and error category.
- **Refresh tools** checks the current scope. Save edits before choosing **Retry failed** or **Reclassify**. Check the count and models before confirming. Background calls may incur charges. Existing routes remain usable during a rerun and after failures. A failed cache write shows a count of memory-only routes. The next batch retries writing those still in scope.

The cache in `DSH_HOME/lazy-tools/tool-routes.json` holds up to 2,048
fingerprints and routes keyed by model and definition summary. Definitions beyond the active limit use local groups. Only failures
retry after two seconds. After a second failure, existing routes remain usable.
A refresh can retry automatic classification after five minutes. Failed manual
jobs require a new confirmation during the current run. Disabling the feature cancels
queued and in-flight work and restores local routes, preserving the disk cache.

### Offline classification

A DSH agent with no tools classified the rc.4 standard catalog once from
names and short descriptions. The reviewed routes ship with the plugin.
By default new tools use local heuristics without model calls. For custom deployments, ask a trusted agent to
group approved metadata by capability with each name appearing once. Review
its output before adding entries under the `lazy-tools` config.

```yaml
toolRoutes:
  - route: files/archive
    names: [archive_find, archive_read]
```

Roots are `files`, `jobs`, `agents`, `planning`, `communication`, `development`,
`media`, `web`, `data`, `memory`, `office` and `other`. Topics start with a lowercase letter and
use up to 24 lowercase ASCII letters, digits, underscores or hyphens.
Invalid paths are ignored. The last valid assignment wins. Routing does
not grant access or change activation policy.

### Flow

```
Prompt: guard and always-on schemas, plus a compact on-demand tool index
   │
   ▼
model: tool_search({ tool_names: ["todo_write"] })
   │  └─ returns the match status, records it in the agent's activation set
   ▼
next turn: model calls todo_write directly (full schema now in the tools list)
```

## Design constraints & known limitations

- **Activation applies from the next model step.** The current step already
  captured its tool declarations and PTC bindings. Call the activated tool on
  the next model step, after the activation result comes back.
- **The catalog stays discoverable.** Activated tools stay in the index to avoid
  repeated snapshots. Current declarations determine readiness. `tool_search` pages through the complete catalog currently
  reachable by the agent. When the host uses a complete custom system prompt,
  the `tool_search` declaration still describes how to browse.
- **Scope restrictions compose.** The agent's registry applies the plugin's
  restriction alongside restrictions from the host and ancestor scopes. A
  lookup returns `not_found` for a tool denied by another restriction.
- **Tool origin does not matter.** Host composition, agent presets (on the
  Web/Desktop surfaces every model-facing tool is mounted by a preset), MCP
  servers, and tools registered after the agent was created all go through the
  same deferral/search path.
- **PTC mode calls through `run_code`.** The model uses
  `tools.tool_search(...)` inside the program. Activated tools appear in the SDK
  bindings on the next step.
- **State is not persisted across sessions.** The loaded-tool set lives only
  for the current process; a resumed/forked agent re-defers per configuration.
  This avoids writing custom session events that are not registered in
  `KNOWN_SESSION_EVENT_TYPES`.
- **Tools in the agent's own scope are never taken over.** Tools registered in
  that agent's own scope (`tool_search` / `defer_execute_tool` themselves) stay
  visible; `Defer(*)` does not apply to them.
- **Auto-tuning measures existing history.** It fires at session start, when the
  new session has made no tool calls yet, so it ranks the project's *prior*
  record. A freshly adopted project keeps the global configuration until it
  accumulates `autoTuneMinSamples` calls.
- **Project entries are keyed by absolute path.** Moving or renaming a project
  directory leaves its old entry unmatched (the project falls back to the global
  configuration and starts measuring again). Migrate or delete the key in
  `~/.dsh/lazy-tools/projects.json` if you want to carry the tuning across.
- **Auto-tuning touches nothing but its own store.** It writes one plugin-owned
  file, registers no session events, and never edits DSH's configuration
  documents, so it cannot conflict with other plugins or version validation.

## Development

```bash
pnpm install
pnpm run typecheck        # TypeScript type check (src)
pnpm run typecheck:tests  # TypeScript type check (tests)
pnpm test                 # vitest unit + integration tests
pnpm run lint             # oxlint
pnpm run build            # tsc + tsdown bundle into lib/
pnpm run verify:client    # check the built browser bundle against the kernel contract
pnpm run check            # everything above, in order
```

`verify:client` deserves a word. Whether the settings page appears depends on
three rules the **browser kernel** enforces and the build does not: register a
factory under the package name, require only modules the shell already provides,
and export `apply`/`inject`. A packaging mistake therefore shows up as a blank
page for the user while `pnpm run check` stays green. The script executes the real
built artifact through a stand-in module loader and turns that class of bug into a
reproducible failure.

> After changing the browser half, an **already-running DSH window will not show
> the new page**: the client plugin graph is composed at startup, and package
> metadata caches the negative "not a client package" verdict until restart.
> Restart DSH (see "Configuring it in the UI").

See [CONTRIBUTING.md](CONTRIBUTING.md) for the contribution flow, the source
layout, and how to try a change inside a real harness; [CHANGELOG.md](CHANGELOG.md)
for release history; and [SECURITY.md](SECURITY.md) to report a vulnerability
privately. CI runs lint, both typechecks, tests and the build on Node 22 and 24
(see [.github/workflows/ci.yml](.github/workflows/ci.yml)).

## License

This project is released under the MIT License — see [LICENSE](LICENSE).
