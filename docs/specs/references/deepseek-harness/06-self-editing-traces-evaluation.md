# DeepSeek Harness: self-editing, traces and evaluation

Source: `references/deepseek-harness` (read only; one squashed commit, merge of `worktree-release-dsh-0.2.3-alpha.3`, 2026-11-28). Everything below is read from files; "not found" means I did not find it.

## 1. Creator mode

**What it is.** Not a separate engine. The "Creator" preset (and, since a later note, also Standard and PTC) turns on the existing `plugin_manager` tool plus a read-only `cordis_inspect` tool, and mounts one skill, `dsh-doc`. Creator also adds a "customization intent" to the system prompt (test `apps/web/tests/creator-persona.e2e.ts`). Decision record: `.agents/notes/implemented/architecture/2026-09-16-creator-persistent-plugin-management.md`. The earlier design (agent defines generated code that runs in a `node:vm` realm: define/run/stop/undefine, "self-referential toolset") was **superseded**: those model-facing tools are gone; the runner's write API remains only for programmatic and browser consumers (`packages/extensions/cordis-host-runner`). Their stated reason: two plugin lifecycles (generated code vs installed bundles) was worse than one.

**Tools the agent gets.**
- `plugin_manager` (`packages/boot/plugin-manager/src/tools.ts`). Actions: `list_plugins`, `list_bundles`, `set_plugin`, `set_bundle`, `install_bundle`, `remove_bundle`, `list_version_exemptions`, `set_version_exemption`. `target` is an entry id, package name or install spec (an absolute package directory for a locally authored bundle).
- `cordis_inspect` (`packages/extensions/tool-cordis`): no `query` returns the provider directory; with `query {platform, provider, method, input}` it reads one declared method. It cannot call service methods, configure plugins or run code.
- `plugin_market` (list indexes, search, versions; third-party text is marked as data, not instructions).
- Ordinary file/shell tools (the agent writes the package into the workspace) and the `skill` tool.

**How a plugin is authored.** Skill `packages/preset/agent-preset/skills/dsh-doc/` (SKILL.md + 17 `references/*.md` + two copyable `templates/`: `decoration` (UI) and `mcp` (config-only bundle)). The procedure (`references/plugin-development.md`): resolve what the user wants and where it appears; discover only needed APIs; copy a template into one workspace directory (package.json, `cordis.patch.yml` Loader patch, Host `index.js`, Client `client.js`, locale, DETAIL.md, icon); check JS syntax and manifest; call `install_bundle` with the directory; read the result (`application` and `warnings` decide whether it is live); exercise the capability or inspect the live registration; fix defects in the same plugin; stop (no speculative variants, no mock HTML previews). The agent is told never to hand-edit the profile `package.json` or `cordis.patch.yml` or run pnpm in the profile directory. Knowledge sources are ordered, not forbidden (a later note moved long recipes into `references/` so the first skill load is ~3.9 KB, below the tool-result pruner's 8192-char head/tail cut; a test checks that).

**Build, install, load.** `install_bundle` runs inside the plugin manager (`packages/boot/plugin-manager`): takes the profile write lock, snapshots `package.json` and `pnpm-lock.yaml`, checks `engines.dsh` / DSH peers before pnpm runs, runs pnpm (scrubbed environment, captured output, idle timeout kills the whole process tree, `.plugin-manager/run.json` records the running pnpm), validates the bundle, saves selection in `dsh.profile.bundles`. With HMR on, the profile recomposes and the new Loader rows mount live (result `application: applied`); without HMR the result is `restart-required` and carries a `nextStep` sentence for the model. Replacing an already installed package needs a restart. There is no build step the agent controls beyond what the plugin ships (plain JS in templates).

**Live-runtime inspection.** `cordis_inspect` providers:
- Host (five, in `cordis-host-runner/src/inspect-providers.ts`): `Service.listService`, `Event.listEvents` (from a generated catalog), `Config.listConfigs` (walks the live Loader tree: entry ids, plugin names, Config status `schema|absent|unsupported|tree|inactive`; one entry projects to a JSON Schema plus its `packageDir`), `Runtime.getVersion`, `Tool.listTools` (every tool schema the calling agent can call).
- Client (browser half, needs a connected page; first valid page response within `clientInspectTimeoutMs`, default 10 s): among them `Slots.listSubTree` (`cordis-client-runner/src/client/providers.ts`), which returns compact live trees of UI "Slots" and "Factories" and, for one exact `root`, its registration options and props; plus a `Builtin` provider for the browser module loader. "Runtime slots" = these live Slot registrations in the web client that a plugin can contribute UI into. Errors are typed (`INSPECT_PROVIDER_NOT_FOUND`, `INSPECT_TIMEOUT`, `INSPECT_CLIENT_UNAVAILABLE`...).

**Failed plugin.** Documented table in the plugin-manager README ("Failure behavior"): pnpm or bundle-validation failure restores the manifest and lockfile (downloaded files may remain); enable failing keeps the installed dependency and saved selection and reports failure; failed resolution publication keeps disk changes and the previous runtime table and reports `application: 'failed'`; removal stops at the failed step. New or changed Loader entry failures fail the operation; unrelated already-inactive entries return warnings. Not found: an automatic rollback of a plugin that installs and loads but misbehaves at runtime, a health check after load, or per-plugin version history (the note rejects "moving generated-code versioning into Plugin Manager").

**What stops damage.** Little technically; mostly a gate and honesty. (a) Every `plugin_manager` action, even list, needs `danger-full-access` or per-call approval (`ctx.sandboxPolicy`; `never` denies). The note states why: "profile changes can load code with host permissions and affect other sessions". An approval does not change the session permission mode. (b) Version compatibility check before download. (c) Package scripts: pnpm 11 build approvals (`allowBuilds`), listed as pending. (d) Documentation says loading the skill authorizes no change. (e) `SAFETY.md`: sandbox, approval and permission controls do not guarantee isolation; run in a disposable VM. A created plugin runs with host permissions in-process. No code review step, no test gate, no sandbox for the plugin itself.

**Persisted.** In the profile directory: `package.json` and lockfile (dependency), `dsh.profile.bundles` selection, `node_modules`, logs under `.plugin-manager/logs`. Changes affect every session in that profile and survive restart. The authored source stays in the workspace (the agent's own directory), which is the only "version" of it; any git history there is the user's.

## 2. Skills in `.agents/skills` and `.claude`

`.claude/skills` is a 4096-byte entry (a symlink/placeholder in this checkout; contents not readable). `.agents/skills` has 22 skills. These are the **maintainers' repository workflow for coding agents working on the DSH repo**, not the product developing itself: nothing found shows the shipped harness editing its own source. The product-facing skill is `dsh-doc` (section 1). One line each:

- agent-experience: how to write model-facing tool definitions, skills, context loading.
- cordis-styling-nitpicking: review Cordis plugins for singleton state, unreversed side effects, cleanup.
- dsh-archive-agent-notes: add, prune, archive design notes (Agent Notes).
- dsh-ci-test-reliability: make tests non-flaky under CI concurrency, clocks, subprocesses.
- dsh-client-ui-ux, dsh-responsive-ui, dsh-official-plugin-artwork: UI review and plugin icons.
- dsh-code-review: reviewer orientation: AGENTS.md conventions, defensive patterns, ADRs, gates.
- dsh-create-upgrade-guide: record every externally visible breaking change immediately.
- dsh-cua-macos-signing: macOS computer-use signing setup.
- dsh-doc-writing, dsh-prose-standard, dsh-translate-docs, dsh-trim-cot-leakage: docs and bilingual prose standards (trim prose that reads like a leaked reasoning transcript).
- dsh-error-handling: typed failures, containment, unknown-outcome reporting.
- dsh-find-simplifications: evidence-backed simplification proposals.
- dsh-merging-stacked-prs, dsh-pr-description, dsh-pre-push-checks: PR stack landing, description sections, choose the smallest relevant checks via `change-scope` (never the full suite by reflex).
- dsh-session-projection: how to add a session-derived projection.
- dsh-speed-up-perf: benchmark and CI performance-gate design.
- record-browser-gif: demo GIFs for PRs.

Gates the skills lean on: `pnpm run change-scope`, typecheck, lint, `doc-sync`, snapshots, coverage; all CI-owned.

## 3. Traces and the Trajectory view

- **No separate trace store.** The durable **session log** (JSONL or SQLite; versioned format, `docs/session-format-status.md`) is the trace. AGENTS.md rule: "Model-visible if and only if logged": anything reaching a model request must be reconstructable from the log, so a new model-visible input needs a session event. Fork, export, replay all work from it.
- **Trajectory view** (`packages/client/ui-trajectory`): a tab in the conversation "view ring". It is a **pure projection** over the loaded session window: turn-aware ledger of User, Assistant, Tool, nested Subtool, steering/context inputs and compaction, with turn and step boundaries; request prompt changes shown per source with diff (Update / System Prompt / Tools tabs), tool-catalog changes. An inspector per record shows token usage, duration, Input, Output, Timing, images; for a request it carries retry count and last attempt error. A timing overview at the top shows start/duration spans with Assistant spans split into TTFT and decoding (500 ms hover for exact clock), drag to select an interval, wheel to zoom. Virtualized (50-node tail window, loads older pages). Raw tool results are held only in memory for a live session (`maxResultsPerSession` 1000), cold or exported sessions show rendered content only. Tool schema shown is the recorded one.
- **Stored:** events; whole-session counts and wall times (turns, steps, LLM, tool, first-token, decode) via `session-stats` projection; session titles; checkpoints.
- **Telemetry:** `packages/telemetry/otel` is only a transport factory (`ctx.otel`, event and session-log channels). Product analytics and feedback-authorized session upload sit on top; redaction rules are per deployment; best effort, queued data can be lost on crash. This is reporting, not analysis.
- **Agent-readable trace tools:** `session_search`, `session_event_read`, `session_event_search`, `session_event_trace` (relationships and replacements of a cited event), `session_trace` (lineage of sessions), read-only and authorized from the calling session. The agent can query past sessions; nothing computes a verdict.
- **Analysis / "what went wrong": not found.** No derived report, findings, severity, rule set, or LLM summary of a session. The Trajectory view is a viewer; the human finds the cause.

## 4. Evaluation

- **Tiers** (`docs/testing.md`): unit; coverage gate (per-file 100% on `packages/*/*/src`); keyless **recorded-session snapshots** (`snapshots/`); owner-local expected output; web browser snapshots in Chromium (WebKit for one picker); real-API e2e that self-skips without `DEEPSEEK_API_KEY`; benchmarks.
- **Snapshots** (`snapshots/AGENTS.md`): a committed session JSONL is both replay input (the recorded model responses via `test-support/llm-replay`) and the expected persisted output. Processes start through the shipped `dsh` CLI with a profile. Volatile ids and system prompts/tool schemas are replaced by tokens (committed sessions are normalization fixed points); workspace-mutating scenarios commit the full expected workspace as a separate oracle (model prose does not prove the effect). Record and refresh need a key and write version-named generations; every diff is reviewed by a person before commit. Rule: any non-trivial model- or user-visible change must update a snapshot in the same PR; both TypeScript and Python SDK expected outputs too.
- **test-support**: `llm-replay`, `llm-mock-server` (fault server for adapters and recovery), `session-snapshot`, `agent-loop-testkit`, `tool-testkit`, `client-runtime`, `remote-mock`, `loader-smoke`.
- **Benchmarks** (`benchmarks/`, `BENCHMARK.md` is only a pointer to the Python SDK getting-started): performance gates per user path, not agent quality. Synthetic fixed inputs, fresh child processes, wall-clock budgets as reviewed source constants (no env override), a failed phase reruns once, CPU/IO-aware rescaling to reference machine profiles, memory-capped reruns (4/8 GiB), HTML report as CI artifact. No result-over-time comparison found; the gate is a fixed budget.
- **Python** (`python/`, `pytest.ini` testing `python/sdk/tests` only): a client SDK driving the bundled `dsh --profile sdk` runtime over newline-delimited JSON-RPC; its outputs are also projections of the loop and kept in sync with TypeScript SDK expectations. Not an evaluation harness.
- **LLM judge / agent-quality evals / archive-and-compare of runs:** not found. Real-API tests assert behavior ("do not ration real-API tests"; smoke tests booting a shipped profile), no rubric, no scoring.
- **CI:** `.github/workflows/ci.yml` (static, 2 coverage shards plus merged report, lint/typecheck, benchmarks 2 shards plus report, build, snapshots and artifacts, web snapshots, Node compat), separate Windows and Python workflows, verdict jobs `all checks passed`, `windows checks passed`, `python checks passed`; lefthook runs only fast staged checks, pre-push runs typecheck; `Makefile` is just short names for pnpm scripts; `scripts/` holds ~hundreds of gates (`change-scope`, `verify-*`, doc budgets, empty-catch checker, vendor manifest).

## 5. Release, promotion and rules for AI-authored changes

- Release: branches `release/dsh-x.y.z`; PRs into master or a release branch run the `Policy` workflows (`pull_request_target`, so definitions come from the base branch; Master Change, Pre-Merge Check, Approve Check). `weighted-approval*` workflows implement a weighted-approval check. Version baseline per sequence; `release:dsh` bumps all manifests and commits; **a human creates the `dsh-v*` tag after the bump merges; publication is a manual `workflow_dispatch` of `release-publish.yml` from a tag**; no local publish; the publisher compares each tarball against the registry (already published / new / changed-without-bump). Prereleases alpha < canary < rc < stable. Tags seen: `v0.2.1-alpha.1..4`, `rc.1..4`; head is `dsh-0.2.3-alpha.3` from a worktree release branch (history is squashed, so I cannot show the promotion flow itself). Desktop publish uses approval Environments (`desktop-test`, `desktop-production`) and rollout workflows.
- Contribution: `CONTRIBUTING.md` accepts **no external PRs** now; ecosystem plugins encouraged (`dsh-plugin` topic). `AGENTS.md` is the agent rulebook (symlinked as `CLAUDE.md`): pre-stable APIs (update every consumer), persistence migrations never overwrite committed session generations, an upgrade guide for each breaking change, "plugins not loop changes", errors fail loud, tests must change with behavior, relevant (not full) local checks before push and report only commands actually run, PR descriptions via skill, labels taxonomy, rebase with rerere and `--force-with-lease`. `.agents/notes/` (proposed/implemented/rejected/archived, archived frozen and gated by a script) stores decision rationale, which agents are told to read and not to edit when archived.
- Keeping AI-authored changes safe: mostly **process and CI** (mandatory snapshot update, 100% coverage, human diff review of recorded output, merge policies, weighted approval), not a technical gate on trace quality.

## 6. Stability warnings

`README.md`: "developer preview ... THERE WILL BE COMPATIBILITY-BREAKING CHANGES." `SAFETY.md`: experimental, no security audit, not production ready, sandbox and approvals do not guarantee isolation, use a disposable VM, no warranty. AGENTS.md: public APIs pre-stable; `packages/experimental` has no product-support commitment. Plugin install and updates may need restart; version exemptions "risk crashes and data loss".

## Compared with our plan

| Our plan item | Theirs | What to adopt |
|---|---|---|
| T0 data reload at turn boundary | Not found as such; config HMR for profiles (`dsh-hmr` serializes reloads, file watching and management writes) | Keep our snapshot-swap design; note their HMR recomposes the Loader tree |
| T1 plugin with version and health | Bundles via pnpm into a profile, live HMR mount; no health check, no version history, no per-plugin rollback | Add health check and last-good pointer, which they lack |
| Edit in a worktree, never the live tree | Authoring happens in the workspace, then `install_bundle` copies into the profile | Same idea; ours is stricter (git worktree) |
| Gate (typecheck, tests, features) | None on the created plugin; only syntax check by the agent plus approval | Our gate is a real gain; keep it |
| Promotion by risk class, protected paths | One uniform gate: full access or per-call approval for every action | Adopt per-call approval for T1; add protected paths |
| Rollback | Manifest and lockfile restore if install fails; nothing after load | Keep auto-revert after post-swap smoke |
| Agent inspects live runtime | `cordis_inspect` (providers: Service, Event, Config, Runtime, Tool; Client Slots) | Adopt: a read-only, typed inspect tool listing live tools, config schema, version |
| Plugin authoring guidance | `dsh-doc` skill with references and templates; progressive disclosure under the pruner threshold | Adopt: skill plus templates, length tested |
| Trace capture | Session log is the trace; "model-visible implies logged" | Adopt the invariant |
| Turn report and findings | Not found | Ours is new |
| Viewer | Trajectory view: ledger, timing overview, prompt diff, inspector | Adopt layout ideas; derive from the same log |
| Judge, comparison, gate | Not found; fixed-budget benchmarks; recorded-session replay as oracle | Adopt replay and normalization fixed points as the base of our baseline traces |
| Run archive | Not found for live runs | Ours (T0 archive) |

## Ideas worth taking

1. One lifecycle for created capabilities (their note rejected a second one), reusing the normal install path.
2. The inspect tool: directory first, then exact query; typed errors; works for the agent and the UI.
3. A skill with ordered knowledge sources, copyable templates, and a rule that the skill grants no permission.
4. Result field that says whether a change is live (`application`) plus a `nextStep` sentence, so the model never claims success from logs.
5. Recorded-session snapshots as the regression oracle: replay model output keylessly, normalize volatile ids and prompts, review diffs by hand, version-named generations, never overwrite old ones. This is the closest thing to our "baseline traces".
6. Separate workspace-state oracle (expected final files) because model prose does not prove the effect.
7. Failure table per operation stating which state survives; snapshot and restore only the files you touched.
8. "Minimal relevant checks" skill (`change-scope`) to keep agent pushes cheap; CI owns the exhaustive set.
9. Agent notes: decision records with a frozen archive, so agents see why, not only what.
10. Trajectory projection derived purely from the log, with a per-request prompt-source diff.

## What they do not have that we plan

- Traces that explain: no derived report, findings with evidence, severity, levers, or what-was-good list.
- A gate with trace comparison: nothing compares a candidate's behavior with a baseline run; gates are tests, snapshot equality and fixed performance budgets.
- A judge: none.
- A self-edit gate for the created plugin: no tests, no worktree, no protected paths, no post-load smoke, no automatic revert of a loaded-but-bad plugin.
- Archive of live runs for trend.

## What we should not copy

- Running created code in-process with host permissions under a single approval, relying on a disposable VM disclaimer.
- Mutating a shared profile used by every session (blast radius = all sessions).
- A uniform "full access or ask" gate with no risk classes.
- Hundreds of bespoke gate scripts and human-reviewed snapshot diffs as the only judge of behavior (heavy, not self-explaining).
- The earlier vm-realm generated-code design (they retired it).
- "No external PRs" and single-commit history: not a model for a team repo.

## Open questions I could not answer from the source

- Contents of `.claude/skills` (unreadable entry here); whether it mirrors `.agents/skills`.
- The actual promotion flow and worktree release branches (history squashed to one commit; only tag names and workflow files visible).
- What `weighted-approval` weights, and whether any rule covers AI-authored PRs specifically.
- How Creator mode behaves when HMR is off in practice (documented as `restart-required`), and whether the `dsh-doc` skill has been evaluated for plugin-authoring success rate (no eval found).
- Whether session telemetry upload feeds any internal analysis; only the transport is in the repo.
- Whether the Trajectory view exposes anything for failed-turn diagnosis beyond per-request failure flags and retry details.
