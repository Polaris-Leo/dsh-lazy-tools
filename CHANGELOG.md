# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## Unreleased

## [0.6.0] - 2026-12-29

### Added

- Browse the tool catalog directly from the Plugins tab. Search by keyword, filter by source and see the matching entry count.
- Open Lazy tools settings from the catalog. The original item and package views share the same settings draft and permission checks.

## [0.5.7] - 2026-12-29

### Changed

- Use the DSH settings card surface and hairline separators in both themes.
- Use the host outline button for the source menu and keep it aligned with the search field. Tool discovery and activation are unchanged.

## [0.5.6] - 2026-12-29

### Fixed

- Respect scoped tool restrictions in native and PTC discovery. Preserve Mnemon idle review prerequisites under blanket deferral, including tuned projects.

## [0.5.5] - 2026-12-29

### Changed

- Skip English token sets for phrase-only searches and skip Chinese title matching when no phrase is present. Preserve exact matches, mixed-language ranking and tie handling.
- Minify the settings client bundle without changing deferred loading or tool activation.

## [0.5.2] - 2026-12-21

### Fixed

- Handle wrapped classification JSON and explicit ID lists from different models,
  retry unresolved definitions with clearer instructions, and distinguish model
  request failures and truncated responses from invalid routes in batch history.

## [0.5.1] - 2026-12-21

### Changed

- Use DSH controls and theme tokens for classification, filtering, confirmations
  and switch resets. Let the browser module loader manage the settings stylesheet.
- Align the search and source controls at 32px across light and dark themes.

## [0.5.0] - 2026-12-21

### Changed

- Moved background classification status from conversation replies into plugin settings. Inspect progress, search the tool tree by source and see recent batches without starting a chat.
- Refresh the catalog, retry failures or reclassify eligible tools with confirmation. Keep valid routes available while replacements are pending.

### Fixed

- Restrict classification controls to the owner with writable settings. Confirm only the models receiving a retry. Stop failed manual work after its single retry until explicitly requested again.
- Distinguish failed and partial batches, flag memory-only routes, retry saving them on subsequent writes and synchronize shared route changes.

## [0.4.0] - 2026-12-21

- Prefer current tool names over explicit deprecated aliases with equivalent
  inputs. Keep exact legacy lookups and sample both ends of long requests.
- Fold superseded catalog snapshots and paired updates for expired tools
  under `trimToolHistory`. Preserve host changes and session replay.

- Return idle activations to the searchable catalog after one unused turn.
  Show reload hints for expired candidates. Set `idleTurns: 0` to keep activations.
- Shorten older discovery receipts and duplicate long tool text on the session
  surface. Preserve original events and the newest full result. Set
  `trimToolHistory: false` to disable future replacements.

- Add opt-in background classification for new or changed deferred tool
  definitions. Reuse cached routes, reconcile after completed turns and
  show counts in Web without adding messages to the conversation.

- Browse scoped tools by group and topic. Keep the initial index within 300
  UTF-16 code units and suggest up to three names across diverse groups.
  Rank using route topics and Chinese terms, keep activation receipts short
  and use non-reasoning classification when the adapter supports it.
  Support reviewed offline toolRoutes and read-only previews of required inputs.
- Load one result per keyword query by default. Use top_k for broader
  activation. Read-only queries still preview five alternatives by default.
- Refresh silently added tools before capturing the next tool declaration.

## [0.3.5] - 2026-12-21

- Refresh the scoped catalog before tool discovery and activation, including
  Office tools that DSH makes available without a registry change event.
- Keep the rc.4 official tool names active by default and respect per-agent
  restrictions and explicit configuration.
- Test against rc.4 by default and retain rc.1 through rc.3 in CI.

## [0.3.4] - 2026-12-19

- Show up to 10 matches in the model-facing `tool_search` result, with an omitted
  count when there are more. Each displayed match includes its name, status, and
  a description capped at 120 characters with whitespace collapsed. Descriptions
  are untrusted provider metadata that the model can use to judge what a
  deferred tool does before calling it.
- Replace the `unavailable` tool-search status with the more precise `not_found`.
  A deferred tool that exists is always activated by `tool_search` and reported
  as `loaded` (or `already_loaded`); `not_found` only describes an exact-name
  lookup with no match in the agent's reachable catalog.

## [0.3.3] - 2026-12-18

- Improve Chinese and mixed-language discovery in `tool_search` and
  `skill_search`. Prefer exact names, then rank Chinese phrase and word matches.
- Reserve keyword search results for deferred tools and activate each match once
  per search. Exact lookups still report the matched tool's status.
- Apply global rules when `autoTune` is off, including in open sessions. Saved
  project rankings take effect again when auto-tuning is re-enabled.

## [0.3.2] - 2026-12-18

- Add an opt-in compact skill catalog with `skill_search` for on-demand
  discovery. Keep DSH's native skill loading and `/name` invocation.
- Render the `autoTune` ("Tune from session history") setting as a host-style
  toggle switch instead of a `true`/`false` text field, preserving its staged
  save, reset, read-only, and accessibility behavior.

## [0.3.1] - 2026-12-18

- Expand DSH compatibility to `>=0.3.0-rc.1 <0.4.0-0` and add integration
  checks against rc.1, rc.2, and rc.4 alongside the locked rc.3 checks.

## [0.3.0] - 2026-12-17

### Changed

- **Renamed to `@nakiripolaris/dsh-lazy-tools`.** This fork is now maintained at
  [Polaris-Leo/dsh-lazy-tools](https://github.com/Polaris-Leo/dsh-lazy-tools)
  under its own package scope and distributed as a tarball through GitHub
  Releases. The package name, client module id, Cordis bundle name, repository
  metadata and documentation all use the new identity; the upstream MIT
  copyright notice is preserved.
- Target DeepSeek Harness 0.3.0-rc.3 and its native and PTC root registries.
- Preserve Chat's tool allowlist and DSH's on-demand MCP loader behavior.
- Verify PTC visibility and activation through the real `run_code` dispatch path.

## [0.1.1] - 2026-11-18

### Changed

- **Retargeted at DeepSeek Harness 0.2.2-rc.3.** `engines.dsh` is now
  `>=0.2.2-rc.1 <0.3.0-0`, and the six `@deepseek-ai/dsh-*` peers restate that
  window; the build targets 0.2.2-rc.3. The previous declaration capped the
  window at `<=0.2.2-rc.1`, which put 0.2.2-rc.3 outside it: the compatibility
  gate then refused to load the plugin entirely, so a user on that build saw
  neither the card nor either tool, and nothing in the log named the manifest
  key that caused it.

### Fixed

- **A mask rejected by an inactive agent context is repaired instead of
  degrading silently.** Hiding runs through `agent.ctx.tools.restrict()`, which
  the host refuses with `cannot create effect on inactive context` whenever the
  agent's own context is not active — as it is during a profile reload, preset
  churn, or shutdown, when the registry refresh that follows a `tools/change`
  arrives after that context went inert. The plugin retried nothing, so it
  logged `could not mask deferred tools` and left every deferred tool visible on
  the wire for the rest of the process, while the call guard still withheld
  direct calls — an agent could be told the tool was deferred and then never see
  it disappear. The mask is now re-applied at `system-prompt/assemble`, which
  always runs inside the agent's own turn, so the first request after such a
  rejection already carries the corrected tool list. A healthy agent pays one
  signature comparison per step, not a mask swap, and the failure is logged once
  rather than once per refresh.

## [0.1.0] - 2026-11-08

### Changed

- **The configuration page now lives on the Plugins page.** It moved from
  **Settings → Built-in plugins**, where it was a **Lazy tools** tab, to a
  **Lazy tools** card in the Plugins page's **Official plugins** group: clicking
  the card opens the plugin's own configuration page. That is the placement the
  **Subagent** plugin uses, and it puts configuration where a user looks for it —
  the Plugins page — instead of beside the installation's read-only inventory.
  The registration moved from the `settings.plugins.tab` slot to `plugins.item`,
  so the entry now serves the slot's two views: `summary` for the card's
  one-liner and `page` for the configuration form itself. Nothing about the
  fields, their save semantics, or the live-config behaviour changed.
- **The form also renders on the plugin's package page.** Because this plugin is
  a profile dependency rather than a bundle the installation supplies, the
  Plugins page files it in **two** places: as an installed *package* in the
  **Installed** group — whose detail page showed a description, a row list, and
  an enable switch but no way to configure anything — and as an official plugin
  in the **Official plugins** group. It therefore also registers
  `plugins.bundle.config`, keyed by the package name, which puts the form on the
  package page itself (above the parts list). The Official group's card is still
  registered, and both surfaces render the **same component over one shared
  controller**, so an edit staged on either page is visible on the other and a
  save is a single revision-fenced write. The **Subagent** plugin has no such
  second surface, which is why comparing the two did not reveal it.
- **Retargeted at DeepSeek Harness 0.2.2-rc.1.** The manifest declares
  `engines.dsh: ">=0.2.0-rc.2 <=0.2.2-rc.1"` (the compatibility gate reads that
  key and then ignores peer ranges) and the `@deepseek-ai/dsh-*` peers restate
  the same window. The lower bound is a hard requirement: 0.2.2-rc.1 stopped
  handing `tools` to the `system-prompt/assemble` waterfall, so hiding moved to
  the per-scope `agent.ctx.tools.restrict({ deny })` mask. DSH applies that mask
  to both the prompt tool provider and dispatch lookup, so a direct call to a
  still-deferred tool keeps the guard's "call `tool_search` first" refusal —
  the pipeline runs `tools/pre-execute` before it resolves the tool.
- **The search catalog is read from the registry, not from the assembly.** The
  per-agent catalog is rebuilt from `ctx.tools.schemas(agent)` with this
  plugin's own mask lifted first, so a deferred tool stays discoverable while a
  tool another policy denies stays out of `tool_search` and reports
  `unavailable`.

### Added

- **Settings page in the Web/Desktop UI.** The plugin now ships a browser half
  (`dsh.client` plus `lib/client.js`) that renders the **Lazy tools**
  configuration page, opened from its card in the Plugins page's **Official
  plugins** group (`plugins.item`). All six configuration fields
  are editable there — `defer` and `noDefer` as comma-separated boxes, the
  auto-tune switch, and the three auto-tune numbers — with staged edits, a
  per-field **Overridden** badge and **Reset to default**, and a single save. The
  `defer` / `noDefer` boxes show the shipped preset while the pattern pair is
  unconfigured, so the displayed value always matches what the plugin enforces. A
  save is
  written as a revision-fenced settings mutation against the plugin's own entry,
  so a concurrent change is reported rather than silently overwritten. The page
  registers through `configForms.whileServed` and exists only while the Host
  serves the `lazy-tools` namespace, so a deployment that never loaded the plugin
  shows no trace of it.
- **Live configuration updates.** Every `Config` field is now `.volatile()`, and
  the plugin reads its configuration through those references on each request
  instead of snapshotting them at install. A save on the settings page therefore
  takes effect on the next model request with no restart: the edit commits into
  the running references, the plugin re-ranks every live agent on
  `loader/volatile-update`, and per-project overrides still take precedence over
  the edited global layer.
- **Browser-verified rendering, and the two defects that fixed.** Driving the
  real client in headless Chromium surfaced two problems no Node-side test could
  see. First, the store's `getSnapshot` rebuilt its projection on every call, so
  React re-rendered forever and threw "Maximum update depth exceeded" (#185),
  rendering the page blank; the projection is now cached and invalidated only on
  change. Second, `defer`/`noDefer` were rendered one-entry-per-line, but the
  shared `SettingsValueField` is a single-line `<input>`, which strips newlines —
  `bash, read` displayed as `bashread` and was written back as a single tool name,
  corrupting the list. Both fields are now comma-separated (newlines still
  accepted), which round-trips intact. Each fix carries a regression test that was
  confirmed to fail against the old behavior.
- **`pnpm run verify:client`.** A check for the three rules the *browser kernel*
  enforces and the build does not — register a factory under the package name,
  require only shell-provided modules, and export the activatable face. It runs
  the real built bundle through a stand-in module loader, so a packaging mistake
  fails here instead of showing up as a blank page at runtime. Wired into
  `pnpm run check`.
- **Zero-config default preset.** A fresh install defers the long tail and keeps
  `read`, `write`, `edit`, `bash`, `glob`, `grep`, `web_search`, `web_fetch`,
  `ask_user_question` and `skill` directly callable, so the plugin is useful
  without writing any configuration. Naming `defer` or `noDefer` replaces the
  preset entirely, so `defer: []` still means "defer nothing".
- **Per-project auto-tuning.** The first session to report a working directory
  mines that project's last 30 days of persisted session history
  (`~/.dsh/sessions/<project>/`), ranks tools by `tool/call` frequency, and
  keeps the top `autoTuneTopN` (20 by default) active while deferring the rest.
  A `defer_execute_tool` call counts as usage of the tool it activates, so a
  tool the model keeps reaching for promotes itself out of the deferred set.
  Tuning is skipped entirely below `autoTuneMinSamples` (200) in-window calls,
  and a project is refreshed at most once per local calendar day.
- **Global + per-project configuration layers.** The `defer`/`noDefer` written
  in the profile is the global rule for every project; auto-tuning records its
  result in a separate per-project store (`~/.dsh/lazy-tools/projects.json`)
  keyed by absolute project path. Precedence is project override > global, and a
  project entry replaces the pattern pair rather than merging it, so a global
  `Defer(git_*)` cannot keep deferring a tool inside a tuned project. The global
  configuration is never rewritten by a scan.
- CI workflow (lint, both typechecks, tests and build on Node 22 and 24),
  Dependabot configuration, issue and pull-request templates, and the standard
  community files (`LICENSE`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`,
  `SECURITY.md`).
- **PTC `tools:sdk` filtering.** In Programmatic Tool Calling mode the model
  receives compiled SDK declarations instead of native tool schemas. Deferred
  tools are now filtered out of that block as well, so a PTC agent gets the same
  context saving as a native-calling one.

### Fixed

- Deferred loading now works on the Web/Desktop surfaces. Those surfaces mount
  every model-facing tool through a per-session agent preset, so the global tool
  layer the plugin used to read is empty there and nothing was ever deferred.
  Hiding is driven by the per-scope `restrict` mask instead, which reaches
  inherited and ancestor-plane tools alike, and the registry is left untouched.
- Auto-tune measures its ranking window with the same clock the daily throttle
  decides on. A caller-supplied `now` used to be dropped before the scan, so a
  run could rank one window and stamp another.
- `tool_search` reports `unavailable` for an exact name it cannot reach instead
  of silently returning an empty result.
- The reserved `run_code` transport is pinned as a guard, so `Defer(*)` cannot
  leave a PTC-mode agent with no tools at all.
- The `defer` and `noDefer` boxes no longer render empty on an unconfigured
  install (#186). The settings plane drops any field whose projected value is
  `undefined`, and this plugin deliberately left the pattern pair undefined while
  unconfigured, so both boxes displayed nothing while the Host was in fact
  deferring the long tail — the form claimed "defer nothing" about a deployment
  doing the opposite. The shipped preset is now resolved at the display layer, so
  the box shows the enforced value without altering it.

### Changed

- The plugin's listeners fail open: a defect there logs a warning and offers
  every tool, rather than failing a model request or a registry mutation.

### Removed

- **`deferToolLoading`.** It duplicated `defer: []`, which already meant "defer
  nothing", so the two could only disagree. Switching deferring off is now that
  empty list. A profile row still carrying the key keeps working: the schema no
  longer declares it, so Cordis ignores the unknown field, and an explicit
  `defer: []` is what actually expresses the intent. Deployments relying on
  `deferToolLoading: false` alone should write `defer: []` instead.

## [0.0.1] - 2026-08-14

### Added

- CodeBuddy-style deferred tool loading for DeepSeek Harness: `tool_search`,
  `defer_execute_tool`, the `tools/pre-execute` guard, and the
  `Defer(...)` / `NoDefer(...)` / `deferToolLoading` configuration surface.

[0.6.0]: https://www.npmjs.com/package/@nakiripolaris/dsh-lazy-tools/v/0.6.0
[0.5.7]: https://www.npmjs.com/package/@nakiripolaris/dsh-lazy-tools/v/0.5.7
[0.5.2]: https://www.npmjs.com/package/@nakiripolaris/dsh-lazy-tools/v/0.5.2
[0.5.1]: https://www.npmjs.com/package/@nakiripolaris/dsh-lazy-tools/v/0.5.1
[0.5.0]: https://www.npmjs.com/package/@nakiripolaris/dsh-lazy-tools/v/0.5.0
[0.4.0]: https://www.npmjs.com/package/@nakiripolaris/dsh-lazy-tools/v/0.4.0
[0.3.5]: https://www.npmjs.com/package/@nakiripolaris/dsh-lazy-tools/v/0.3.5
[0.3.4]: https://www.npmjs.com/package/@nakiripolaris/dsh-lazy-tools/v/0.3.4
[0.3.3]: https://www.npmjs.com/package/@nakiripolaris/dsh-lazy-tools/v/0.3.3
[0.3.2]: https://www.npmjs.com/package/@nakiripolaris/dsh-lazy-tools/v/0.3.2
[0.3.1]: https://www.npmjs.com/package/@nakiripolaris/dsh-lazy-tools/v/0.3.1
[0.3.0]: https://github.com/Polaris-Leo/dsh-lazy-tools/releases/tag/v0.3.0
[0.1.1]: https://github.com/studyzy/dsh-lazy-tools/releases/tag/v0.1.1
[0.1.0]: https://github.com/studyzy/dsh-lazy-tools/releases/tag/v0.1.0
[0.0.1]: https://github.com/studyzy/dsh-lazy-tools/releases/tag/v0.0.1
