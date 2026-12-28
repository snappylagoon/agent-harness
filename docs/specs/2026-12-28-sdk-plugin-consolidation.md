Status: Approved plan, implementation in progress (Waves 1–4 landed; Wave 5 packaged-binding/rollback, Wave 6 CLI/example/offline-walkthrough slices and focused Wave 7 evidence landed; full golden, desktop/native and browser/live gates remain open). Baseline dev at fcf0387c1.

# Agent Harness SDK and Plugin Architecture Consolidation

## Problem and scope

Application SDKs, engine libraries, official extensions and lint tooling currently share two workspace roots. Release scripts and guards infer ownership from those paths. Make each SDK independently consumable and keep one authoritative source for every official plugin inside this repository. An Angular application such as Genspire must be able to integrate without adopting the desktop UI or cloning the engine.

Limit changes to standalone Agent Harness. Leave Genspire, genspire-workspace, pins, external repositories, catalogues and registry publication alone. Preserve Cordis, the kernel, embedded operation, desktop design, runtime concurrency defaults, identifiers, configuration, aliases, grants and existing public package names.

## Baseline and compatibility

At fcf0387c1 the sequential G00-typecheck passed the root, 57 packages and four apps in 412 seconds. All 33 official plugin sources passed isolated SDK compilation. The lint allowance list is empty. The latest guard run had 103 passes and six inherited evidence failures (repository_agent_instructions, note_project, note_folders, note_git_render, note_environment, note_user). They require real benchmark reports. Do not refresh hashes or relax guards to accommodate moves. Full golden acceptance remains open.

Record manifest names, exports, entrypoints, capabilities, host bindings, runtime dependencies, workers, release producers and physical path consumers before moving their owners. Compare identities and behavior across each move. Reproduce with bun run golden --only=G00-typecheck,G00-guards --jobs=1, bun run lint:plugins and bun scripts/PluginSdkTypesCheck.ts. Run expensive checks serially and record tested revisions and inherited failures.

## Target ownership

| Current source | Destination | Public identity or role |
|---|---|---|
| apps/agent-harness-client-sdk | sdks/agent-harness-client-sdk | @agent-harness/client-sdk |
| packages/plugin-sdk | sdks/agent-harness-plugin-sdk | @agent-harness/plugin-sdk |
| packages/ui-sdk | sdks/agent-harness-ui-sdk | @agent-harness/ui-sdk |
| packages/plugin-lint | tooling/plugin-lint | @agent-harness/plugin-lint |
| packages/plugin-<id> for the inventory below | plugins/<id> | @agent-harness/plugin-<id> |
| apps/ | apps/ | API, desktop and CLI composition roots |
| packages/ | packages/ | Internal core, kernel, protocol, events, agent, sessions, storage, harnesses and host libraries |

Keep runtime composition in config/, automation in scripts/, verification in tests/ and usage guides in docs/. Provide examples/client, examples/plugin and examples/ui-plugin. Keep generated releases outside tracked sources.

## Runtime and dependency rules

    Application or desktop/CLI -> Client SDK -> API -> host -> kernel and engine
    Host -> configured official or external extension -> Plugin SDK
    Desktop -> UI contribution -> UI SDK

Keep local dispatch and embedded transports. The host owns composition, injection and shared runtime identities. Libraries stay independent of concrete extensions. Plugins use registered services, capabilities and events through documented contracts and declared dependencies. Enforce private import restrictions through lint, release input checks and isolated consumers. Browser entrypoints exclude server code. Preserve authorization, tenant and owner isolation across requests, subscriptions, grants and plugin operations.

* Client SDK supports network and local connections, authentication, projects, sessions, messages, turns, streaming, subscriptions, assignments, agents, models, providers, questions, approvals, tools, capabilities and exposed plugin management. Verify cancellation, reconnect, typed errors and protocol compatibility. Browser use requires no React, Bun runtime or ORM.
* Plugin SDK supports lifecycle, services, events, capabilities, tools, agents, providers, models, storage, permissions, configuration and testing. Distinguish public authoring contracts from advanced host bindings for official integrations. Keep private implementations out of releases. Retain Wave files until domain ownership and compatibility are clear.
* UI SDK keeps React extension support for panels, views, actions, menus, theme, notifications, host components, lifecycle, supported services, building and registration. Keep this optional for Client SDK consumers.

## Plugin inventory and migration batches

| Batch | Package suffixes |
|---|---|
| 3A | clock, capability-sample |
| 3B | tools, script-tools, code-graph, code-review, commands, extractors, issue-gate, mcp, skills |
| 3C | providers, models, harnesses |
| 3D | data, notes-data, storage, auth, secrets |
| 3E | agent, agents, projects, prompts, seams, trace |
| 3F | browser-tools, computer-tools, computer-use-dictation, dictation |
| 3G | ui, marketplace, council, task-board |

Adjust ordering for real dependencies. Prove Clock end to end first, then Council as the host-binding and browser case before generalizing to the other 31. Use native moves, retain one source per package and resolve by package name. Verify registry lookup, configuration, bindings, worker entrypoints, isolated compilation, lint and lifecycle in each batch.

Use existing manifests for stable ID, package/version, SDK and host compatibility, provided and required or optional services, capabilities, schema, exports, dependencies and UI contributions where applicable. Keep library-only packages valid. Add entrypoint, plugin, configuration, services, tools, tests and README files as needed.

## Release and authoring workflow

Coordinate versions initially. Emit dist/sdks/{client-sdk,plugin-sdk,ui-sdk}, dist/plugins/<id> and dist/manifests/compatibility.json. Ship JavaScript, declarations, explicit exports, correct dependencies and peers, compatibility ranges, integrity data and installation instructions. Verify releases without unpublished paths or implicit workspace resolution. Allow independent versioning when needed.

Workspace, external local and packaged plugins share one lifecycle. Inventory existing CLI operations before adding proposed agent-harness plugin create, validate, test, build, install and dev commands. Scaffold, resolve dependencies, lint, test in a disposable host, package, validate, install, exercise, reload and disable or uninstall. Reject incompatible artifacts before activation and preserve the prior working installation on failure.

## Delivery and exit criteria

Use sdk-plugin-consolidation as the integration branch with one owner per shared file. Begin inventory and infrastructure together. Keep each migration independently verifiable.

| Wave | Work and completion evidence |
|---|---|
| 0 | Capture the inventory, architecture, path assumptions, release mechanisms and reproducible baseline above. Document discrepancies before relocation. |
| 1 | Support apps/*, packages/*, sdks/*, plugins/* and tooling/* before moving sources. Share discovery where repeated. Preserve preflight, sequential typechecking, TS configs, lint and dependency scans, golden selection, SDK generators, build and desktop packaging, releases, fixtures and docs checks. Compare complete workspace sets. |
| 2 | Move the three SDKs and lint tool individually. Verify stable names, exports, runtime identities and standalone builds after each move. |
| 3 | Move all 33 packages in batches. For Clock prove released SDK compilation, lint, packaging, registration, execution, reload and disposal. Exercise Council host and browser contracts. Require zero duplicate sources and zero new allowances. |
| 4 | Standardize SDK releases and migration policy. A clean external fixture installs and uses each SDK with complete declarations, browser safety where applicable and no engine source. |
| 5 | Verify representative packaged plugins against version, dependency, grant and ownership rules. Test shared identity, private module refusal, activation, rollback, reload and removal. |
| 6 | Provide CLI workflow, reusable test utilities, examples, error guidance and upgrade docs. Demonstrate an empty project reaching a working plugin without cloning the engine. |
| 7 | Verify all workspaces, golden checks, zero lint violations and allowances, 33 isolated consumers, SDK isolation, host bindings, API and CLI smoke tests, desktop packaging, external installation, browser use, compatibility and docs. Report inherited failures separately and require no new failures. |

Update current documentation alongside implementation. Record evidence and remaining limits here as waves land. External Genspire integration follows this milestone.

## Implementation evidence (2026-12-28, Waves 1–3)

Captured from live `git log` and the bounded logs under `work/` through HEAD `fbdb45096` (2026-12-28T10:14:27Z); the spec-only status update does not alter the historical Wave 0 baseline below. No full golden gate or later wave was run/claimed here.

| Wave | Landed evidence | Bounded checks / limits |
|---|---|---|
| 1 | `5e87254e2` five workspace roots (`apps/*`, `packages/*`, `sdks/*`, `plugins/*`, `tooling/*`) and sequential typecheck; `4523f4e5b`, `c46c8bd6c`, `0a0f60e09`, `5ca9cf27c`, `75fadc7f7`, `205a70a9a`, and related discovery/guard updates. Root `tsconfig.base.json` has 63 paths, now pointing at `sdks/agent-harness-{client,plugin,ui}-sdk`, `tooling/plugin-lint`, and 33 `plugins/<id>` packages; root `package.json` declares the five workspace patterns. | `work/wave2-workspace-links.log` 25 pass/0 fail (61 typecheck targets, all listed once, sequential helper); `work/wave2-guard-workspace.log` 4/0; `work/wave2-public-surface.log` 76 pass/0 fail (6 filtered); `work/wave2-browser-safe.log` 10/0; `work/wave2-sdk-focused-tests.log` 24/0 (95 expects); `work/wave2-plugin-sdk-types-check.log` 33 isolated consumers pass. |
| 2 | `454273b86` moved Client SDK (`apps/agent-harness-client-sdk`), Plugin SDK (`packages/plugin-sdk`), UI SDK (`packages/ui-sdk`) and plugin lint (`packages/plugin-lint`) into `sdks/agent-harness-{client,plugin,ui}-sdk` and `tooling/plugin-lint`; `48` follow-ups resolved manifest identity, declaration roots, lock/link metadata and docs. Release checks use manifest/package identity, not fixed SDK folders. | `work/wave1-checks.log` 8/0 (consumer paths, 33 named plugins) + `work/wave1-sdk-roots-test.log` 13/0; `work/wave1-sdk-roots-checks.log` tsc 0; `work/wave1-sdk-declarations-smoke.log` declarations 2,086,490 bytes; `work/wave2-plugin-sdk-wave9-test.log` 16/0 including 121 installed SDK imports and 84 host values; `work/wave1-plugin-sdk-test.log`, `work/wave1-plugin-sdk-wave7.log`, `work/wave1-plugin-sdk-wave8.log`, `work/wave1-plugin-sdk-wave9.log` focused runs; `work/validate-wave3*-releases.ts` release probes/validation show no missing entries/exports for all moved plugins (Clock/Council multi-entry included). |
| 3 | All 33 plugins moved to `plugins/<id>` (native `git mv`): Clock `5bfe4662a`; Council `23b8c0a61`; batches `3e295a2d3` (3A/B), `090e71fa3` (3C), `903e5d95d` (3D), `f286fce1a` (3E), `2df8c1f4a` (3F), `fbdb45096` (3G). `work/wave3g-post-checks.log`: `live_plugin_identities=33 unique_names=33`, `moved_plugin_directories=33`, `duplicate_sources=0`; **61 typecheck targets** exact (`unique_dirs=61 unique_names=61`); package exports, config references and links checked. `0 recorded legacy violations, no changes` (`work/wave3g-lint-plugins.log`, baseline `[]`); `work/wave3g-bundled-manifests.log` **193 pass / 0 fail** (407 expects) for all 33 manifests/capabilities; each wave's release/validation probes (`work/wave3*-release-validation.log`) report no missing entries/exports; focused BDD/unit checks include Clock multi-entry loader/disposal, Council packaged binding/commands/reload/dispose, and `tests/scripts/PluginRelease.test.ts` (latest `work/wave3g-release-test7.log` 23/0, 112 expects with case-distinct exports). | `work/wave3f-plugin-sdk-types-check.log` (2026-12-28T10:09:20Z, exit 0) shows **33 isolated SDK consumers pass (66 PASSED lines incl. duplicate progress logging)** after the first 30 moves; `work/wave3ab-plugin-sdk-types-check.log`, `work/wave3d-plugin-sdk-types-check.log` also pass 33; the **final recheck after 3G** is recorded in `work/wave3g-plugin-sdk-types-check.log` (2026-12-28T10:20:03Z–10:20:44Z, exit 0): **33 isolated consumers** pass (66 PASSED lines with duplicate progress logging), matching the 33 `SDK_CONSUMERS` entries in `scripts/PluginSdkTypesCheck.ts`. Lint baseline remains empty. Gaps/limits: `work/wave3e-focused-guards.log` has **4 inherited `BundleGuards.test.ts` failures** (`packages/core/src/StallWatchdog.ts`, `packages/host/src/PluginBindings.ts`, `packages/host/src/speech/EngineWorker.ts`, and `scripts/PluginDataLive.ts` worker registry/flag cases) and other focused failures noted in logs; a **Trace timeout/flakiness** (Trace-focused test timeout) remains open; packaged host-binding checks still need work for released bundles; the **Task Board export fix** is committed (`ccd7f5646`, "Give case-distinct plugin exports distinct portable release files": `./Ui` -> `Ui.export.js`, `./ui` -> `ui.export-2.js`, `./Pane` -> `Pane.js`, React stays a host peer; `work/wave3g-release-test7.log` 23/0 and scoped current-HEAD `work/wave4-taskboard-export-test.log` 1 pass/0 fail); final Wave 3/7 golden and full gate recheck remain pending. |
| 4–7 | Not claimed complete here; Wave 4 SDK release evidence and Waves 5–6 execution evidence are recorded below, with open gates listed there. | Remaining: browser/desktop use, packaged lifecycle integration beyond focused tests, and the full Wave 7 gates. |

### Wave 4 SDK release evidence (2026-12-28)

| Slice | Commit / files | Verified state |
|---|---|---|
| Aggregate SDK release | `3147e23f6` (`scripts/SdkRelease.ts`, `tests/scripts/SdkRelease.test.ts`, root scripts `build:sdks`, `build:client-sdk`, `build:ui-sdk`; `build:plugin-sdk` preserved) | Calls each producer through a lazy import (a partial checkout still type-checks and unrelated commands work), clears stale output, requires one coordinated version from the SDK manifests, validates every output folder and writes `<out>/manifests/compatibility.json`. Focused tests `work/sdk-release-test.log` 30 pass/0 fail (144 expects); scoped `tsc` clean (`work/sdk-release-tsc.log`). |
| Client SDK release producer | `c7c04a131` (`scripts/ClientSdkRelease.ts`, README, `tests/scripts/ClientSdkRelease.test.ts`) | Writes explicit `.` and `./testing` exports, `zod` dependency, browser-safe bundles and complete declarations under `_vendor/`; verifies isolation and an isolated consumer. |
| UI SDK release producer | `3845ada3f`, `7b921901a` (`scripts/UiSdkRelease.ts`, README, `BuildCli.ts`, tests) | Writes explicit entries over `lib/*.js` and `lib/*.d.ts` (outside `src/`), templates, launcher and README; `BuildCli` typechecks with the locally installed TypeScript compiler (no `bun x`; missing compiler reported clearly). `work/wave4-ui-sdk-release-test.log` 5 pass/0 fail (306 expects). |
| Task Board export fix | `ccd7f5646` (`scripts/PluginRelease.ts`, `tests/scripts/PluginRelease.test.ts`) | Case-distinct exports become distinct portable files (`./Ui` -> `Ui.export.js`, `./ui` -> `ui.export-2.js`, `./Pane` -> `Pane.js`), React stays a host peer; `work/wave3g-release-test7.log` 23/0 and current-HEAD scoped `work/wave4-taskboard-export-test.log` 1 pass/0 fail (13 expects). |
| Final 33 consumers after 3G | `scripts/PluginSdkTypesCheck.ts` (33 `SDK_CONSUMERS` entries) | `work/wave3g-plugin-sdk-types-check.log` (2026-12-28T10:20:03Z–10:20:44Z, exit 0): all 33 official plugin sources typecheck in isolation against the released plugin SDK (66 PASSED progress lines, duplicate logging as before). |

**Verified combined release (bounded run).** Command `bun run build:sdks --out work/sdk-release-combined-20261228T1032Z`
at `HEAD=c7c04a131` (the UI `lib/` and local-tsc edits were uncommitted in the working tree at run time and were committed
afterwards as `7b921901a`): exit 0 in 61.9s (log `work/sdk-release-combined-20261228T1032Z.log`; `--out` was verified
forwarded, the default `dist/` stayed empty with no manifest). Outputs and integrity, verified file by file
(`work/sdk-release-combined-verify.ts`, 260 checks OK, 0 FAIL):

| SDK | Files | Exports / published contract | Integrity |
|---|---|---|---|
| `@agent-harness/client-sdk@0.1.0` | 139 | `.` and `./testing` (`types` + `default`), dependency `zod ^4.6.7`, peers `{}` | `sha256:f52d963e17bb218927012baff772f8ede286ec5485b526c4ae3ea7152b46a77a` |
| `@agent-harness/plugin-sdk@0.1.0` | 3 | `.` (`types` + `default`), dependency `@types/react 19.3.3`, peers `@deepseek-ai/cordis ^4.1.0`, `zod ^4.6.7`, `@modelcontextprotocol/sdk ^1.32.2` | `sha256:3dc42a15f97859014a9ab69d308f145eada80be28f37292d46086080337f91c0` |
| `@agent-harness/ui-sdk@0.1.0` | 27 | `.`, `./Build`, `./BuildCli`, `./Factory`, `./Components`, `./Declarations`, `./Template`, `./Members` over `lib/*.js` and `lib/*.d.ts`; dependencies `@types/react 19.3.3`, `typescript ^7.0.2`; peer `react ^19.3.1` | `sha256:b94798a5502edd4869ce54371c6f366334a6b50206c777287a6ecd21637f1849` |

Manifest header: `schemaVersion: 1`, `name: agent-harness`, coordinated `version: 0.1.0`, host `name: agent-harness`,
`version: 0.1.0`, protocol `{ current: 1, min: 1, max: 1 }`, `uiContract: 9`; `compatibility.host` adds `protocol` to the
client SDK and `uiContract` to the UI SDK, and `compatibility.peers` mirrors each `peerDependencies`. Every export target
existed and was non-empty, with no `workspace:` or local ranges, no `repo` condition or `src/` target; each file's SHA-256
and size matched disk and the aggregate `sha256:` listing matched. Active docs updated with this evidence: `docs/RELEASING.md`
("SDK releases": coordinated versions, offline prerequisites, manifest and integrity, upgrade policy), `docs/PACKAGES.md`,
`docs/CLIENT_SDK.md`, `docs/PUBLIC_API.md`, `sdks/agent-harness-plugin-sdk/README.md`, `docs/PLUGINS.md` (case-distinct
release files), `docs/UI_PLUGINS.md` (local TypeScript compiler, released UI SDK) and `docs/README.md`.

**Remaining gaps (not claimed complete in this Wave 4 evidence).** Clean external consumer installation and use of the
three released SDKs outside this checkout was open in this Wave 4 run; the later external-fixture rerun and the Wave 5–6
slices are recorded in the next section, while browser use, desktop/packaged lifecycle integration beyond those focused
checks, and Wave 7 remain open. The combined run above used the then-uncommitted
UI fix (`7b921901a`, now committed); no combined rerun after `7b921901a`/`03ccf9315` is recorded. Root golden
(`G00-typecheck`, `G00-guards`) and the full lint/test gate were not rerun for this evidence; inherited evidence-gate
failures and the focused `BundleGuards`/Trace limits from Wave 3 remain as recorded. The default `dist` output and the legacy
`build:plugin-sdk` were not re-run in the verified combined run (`--out` only).

### Waves 5–6 execution evidence (2026-12-28)

Captured at `HEAD=3886d0b38` from git and the bounded logs under `work/`; this section records slices, not closed waves.
For the four named commits (`12d013dd8`, `7fed519c6`, `2d366c013`, `3886d0b38`) the bounded evidence logs were recorded
immediately before their commit timestamps.

| Slice | Commit / files | Bounded evidence |
|---|---|---|
| Packaged bindings initialized from host releases | `e4069877c` (`packages/host/src/PluginBindings.ts`, `packages/kernel/src/Boot.ts`, `packages/kernel/src/reload/HostReleases.ts`, `Reloader.ts`, `tests/host/PackagedBindings.test.ts`) | Trusted packaged plugin bindings come from host-supplied releases; `work/wave5-packaged-test-tsc.log` and `work/wave5-host-tsc.log` are empty scoped `tsc` logs (clean). |
| Packaged binding discovery hardened for all host-binding releases | `7fed519c6` (`PluginBindings.ts`, `PackagedBindings.test.ts`) | `work/wave5-release-11.log` (10:48:11Z) released 11 host-binding plugins (`agent`, `council`, `data`, `marketplace`, `mcp`, `providers`, `script-tools`, `seams`, `task-board`, `tools`, `ui`); `work/wave5-release-layout-11.log` (10:47:49Z) shows their entries including `HostBindings.js` (and Task Board's case-distinct files); `work/wave5-packaged-bindings-test2.log` (10:50:54Z) 11 pass / 0 fail (47 expects: explicit `HostBindings` subpath preference, no execution of roots without a binding export, blank/whitespace roots and escaping junctions refused); `work/wave5-plugin-release-test2.log` (10:51:11Z) 23 pass / 0 fail (112 expects); `work/wave5-guard-scoped.log` (10:43:34Z) 90 pass / 0 fail (218 expects; `DuplicationGuard.test.ts` + `PublicSurface.test.ts`). |
| Failed community update rollback | `12d013dd8` (`packages/host/src/methods/Community.ts`, `tests/host/Community.test.ts`) | A failed executable community update restores the previous plugin before remounting; `work/community-fix-test2.log` (10:50:18Z) 38 pass / 0 fail (102 expects) and `work/community-fix-tsc.log` empty (scoped tsc clean). |
| Standalone client SDK example | `0c65bada5` (`examples/client/*`) | `work/client-example-verify-20261228/run.log` shows the offline local/REST/typed-error output; `resolve.log` shows only `@agent-harness/client-sdk`, `./testing` and `zod` resolve from the fixture `node_modules`; `tsc-trace.log` resolves the released `Types.d.ts`; the external check log `work/wave4-external-sdks.log` marks `example:client:public-imports`, `types` and `run` OK. |
| Standalone UI plugin example | `a4f7af128` (`examples/ui-plugin/*`) | `work/wave6-ui-plugin-example-host.log` (10:43:42Z) records the built module rendered under the host React object (`Card`, `CardHeader`, `CardTitle`, `CardDescription`, `CardContent`, `Button`, `Badge`, button setter calls and toast `Hello from the example (1)`); `work/wave6-ui-plugin-example-build.log` is the empty (clean) build log; `work/wave4-external-sdks.log` marks `example:ui-plugin:manifest`, `public-imports`, `build`, `module` (8903 bytes, host identity, no server runtime) and `run` OK. |
| Standalone plugin SDK example | `3886d0b38` (`examples/plugin/*`) | `work/plugin-example-verify-20261228.log` (10:52:40Z, verified in a disposable copy before the 10:53:01Z commit) **SUMMARY: 34 OK, 0 FAIL**: `plugin validate` exit 0 (`plugin-example-validate-20261228.log`, host and sdk `0.1.0`), disposable in-memory test 7 pass / 0 fail (`plugin-example-disposable-test-20261228.log`, 12 expects), `tsc --noEmit` exit 0 (`plugin-example-tsc-20261228.log`), `plugin test` active with granted `hooks_gate` and disposed (`plugin-example-plugin-test-20261228.log`), `plugin build` release hashes `index.js` `5c230c…` and `plugin.json` `dc1b16…` (`plugin-example-build-20261228.log`, `plugin-example-release-sha256-20261228.log`), release host mount registers `plugin:example:example-guard` (`pre_tool_use`/`bash`), blocks `rm -rf` and removes hook and plugin on unmount (`plugin-example-host-check-20261228.log`); `plugin-example-public-imports-20261228.log` lists only the public `@agent-harness/plugin-sdk` import; `plugin-example-resolve-20261228.log` resolves the released SDK and Cordis. |
| CLI plugin workflow | `03ccf9315` (create/validate), `ab85e38f5` (validator workspace dependency), `e0c97cf9d` (build/test), `b655c6a72` (CLI runtime kernel dependency), `2d366c013` (default-closed test grants and `plugin dev` watch) | `work/wave6-cli-focused-tests-final.log` 344 pass / 0 fail (2,630 expects, 5 files); `work/wave6-cli-buildtest-focused-final.log` 352 pass / 0 fail (2,694 expects, 6 files; `PluginLifecycle.test.ts` build validation/staging/previous-release preservation, disposable `plugin test`, offline scaffold create → validate → build → test against the released SDK); `work/wave6-cli-plugin-lifecycle2.log` 8 pass / 0 fail (64 expects); `work/wave6-cli-consent-dev-focused-final.log` (10:52:44Z, after `2d366c013`) 359 pass / 0 fail (2,735 expects, 7 files: `Commands`, `CompletionShells`, `Docs`, `Help`, `PluginAuthoring`, `PluginDev`, `PluginLifecycle`), including default-closed capability refusal, `--grant` consent once for the disposable run, refusal of undeclared/unknown capabilities, `plugin dev` reload/failed reload/invalid code/abort cleanup, and the offline scaffold end-to-end; `work/wave6-cli-typecheck-consent-dev-final.log` and `work/wave6-cli-typecheck-buildtest-final.log` are clean scoped `tsc` logs. Open: `tests/cli/Guards.test.ts` still has 1 failure (`work/wave6-cli-guards-consent-dev.log`, 10:52:50Z, 7 pass / 1 fail; `work/wave6-cli-guards-existing.log` shows the same before `2d366c013`): the "core is imported by the `--local` caller only" expectation receives `commands/BrowserProfiles.ts` (from `ca985605e`) beside `Connect.ts`. |

**External SDK fixture rerun.** `work/wave4-external-sdks.log` (latest observed run 2026-12-28T10:54:43Z) reports
`EXTERNAL_SDKS {"ok":true, "checks":80, "passed":80, "failed":0}`: the manifest schema and portable paths hold, 139/3/27
files match their SHA-256/size and aggregate integrity (`f52d…`, `3dc4…`, `b947…`), all explicit export targets exist, no
workspace/private resolution, each SDK typechecks and runs in a stage outside the repository, and the client, UI and plugin
examples are verified. The earlier run of the same verifier at 10:51:58Z had 5 failures: plugin-sdk `index.d.ts` imported
`react` as an undeclared module specifier; fixture third-party resolution conflicts (content-type/express/express-rate-limit/
body-parser/type-is/negotiator versions and missing wrappy/safer-buffer); client browser bundle `node builtin`; plugin-sdk
consumer `IPlugin<TOptions>` generic arity error; and UI `defineIdentity:false`. That earlier capture recorded the verifier scripts (`scripts/VerifyExternalSdks.ts` and
`tests/scripts/VerifyExternalSdks.test.ts`) as untracked at `HEAD=3886d0b38`; they were later committed as `e040d40c7` and the
current rerun is recorded under "Wave 7 current evidence" below.

**Outstanding gates (open, not claimed complete).**
- Wave 5: the exploratory all-11 live binding probe is not passing evidence (`work/wave5-binding-all11-probe.log` failed in its
  own probe because `cat.providers().map` is not a function; `work/wave5-binding-seams-probe.log` printed only `seams default`);
  packaged lifecycle integration beyond `tests/host/PackagedBindings.test.ts` and `PluginRelease.test.ts` (desktop, sidecar,
  installed host) is open.
- Wave 6: the earlier capture's inherited `tests/cli/Guards.test.ts` failure and missing committed walkthrough are superseded
  by the CLI walkthrough and focused evidence in the next section (the offline walkthrough was verified at `be520f7ee`, and
  `plugin install`/uninstall at `f8c55973b`); live `plugin dev` reload against a running engine or desktop and browser use
  remain open. `work/wave6-createhost-probe.log` (`no storage plugin is mounted`) and
  `work/wave6-createhost-probe2.log` (EBUSY temp cleanup) are exploratory probes and are not counted as passing evidence.
- Wave 4/7: the external rerun used `--out work/sdk-release-combined-20261228T1032Z`; the default `dist` output and legacy
  `build:plugin-sdk` were not rerun. Later Wave 7 evidence is recorded in the next section; full golden, desktop/native,
  browser/live and the inherited evidence-gate failures remain open. `examples/README.md` links all three standalone examples
  with their prerequisites; `docs/CLI.md` and guarded text were not modified here; no network, install, native launch or push
  was run for this evidence.
- Docs check: the earlier capture's 2 pre-existing `docs/CLI.md:10` path problems (`work/docs-check-waves56.log`) were resolved
  by `624073139`; the current `bun run docs:check` passes (`docs:check: 90 files, no problem`, exit 0,
  `work/wave7-docs-check-20261228T112635Z.log`).

### Wave 7 current evidence and CLI walkthrough (2026-12-28)

Captured from git and the bounded logs under `work/`; it separates the golden run at `1dc6a950d` from the later parser fix
`dc6a4242b` and keeps pending gates open.

**Golden at `1dc6a950d`** (`work/wave7-golden-final-20261228T1112Z.log`, `work/golden/report/report.md`; `report.md` names
commit `1dc6a950d221eb32b41f0cc3bb2649a2b26d1892`, started 2026-12-28T11:12:28.172Z, ended 11:20:59.031Z, wall 510.9s, fast
tier FAIL, live/app NOT RUN, "NOT A MERGE GATE", `GOLDEN_EXIT=1`):
- **G00-guards: FAIL**, 96.5s, `tests 103/6/0`; the latest section of `work/golden/report/G00-guards.log` ends
  `Ran 109 tests across 52 files` and `103 pass / 6 fail`. The only six failures are the inherited evidence-gate texts
  (`repository_agent_instructions`, `note_project`, `note_folders`, `note_git_render`, `note_environment`, `note_user`); no
  other guard fails in this run.
- **G00-typecheck: PASS**, 414.3s; the latest section of `work/golden/report/G00-typecheck.log` ends
  `typecheck: 61 workspace scripts passed in 388.2s` (root `tsc --noEmit` plus 61 workspace targets).
- This is a partial fast run (`--only=G00-typecheck,G00-guards --jobs=1`), not the full golden gate.

**Parser dev-dependency fix at `dc6a4242b`.** `dc6a4242b` (11:22:42Z, "Keep the linter parser a bundled build dependency")
moves `typescript-ast` from `dependencies` to `devDependencies` in `tooling/plugin-lint/package.json` (with `bun.lock` and
`tests/guards/PluginLintRelease.test.ts`). Its focused check, `work/wave7-plugin-lint-bundle/guards-release-tests.log`
(11:22Z), is **25 pass / 0 fail (92 expects, 2 files: `tests/guards/NoNewDependency.test.ts` and
`tests/guards/PluginLintRelease.test.ts`)**, including the bundled linter parser tests that the isolated lint and CLI
bundles include `typescript-ast` and run without `node_modules`; `work/wave7-plugin-lint-bundle/tsc-lint.log` and
`tsc-test.log` are empty (scoped `tsc` clean), and `work/wave7-plugin-lint-bundle/{isolated-probe,metafile-probe}.log` show
both bundles carrying the bundled parser (`lint build true`, `cli build true`, isolated `lint run 0 "plugin lint passed"`, CLI
fixture `no findings`).

**At `dc6a4242b` (post-commit logs):**
- Plugin lint: `work/wave7-lint-plugins-dc6a4242b-20261228T1123Z.log` runs `bun tooling/plugin-lint/src/Cli.ts engine .`
  over 33 plugin rows, ends `0 recorded legacy violations, no changes`, `engine lint passed`, `LINT_EXIT=0` (11:23:58Z).
- Isolated plugin consumers: `work/wave7-sdk-types-dc6a4242b-20261228T1123Z.log` ends `SDK_TYPES_EXIT=0` (11:24:38Z) with
  **33 distinct consumers** typechecking against the released plugin SDK (66 `type check PASSED` lines because of the
  duplicated progress logging), matching the 33 `SDK_CONSUMERS` names.

**External clean-room checks (84/84).** `work/verify-external-sdks-uamefM/VerifyExternalSdks-cli.log` (11:12:06Z) ends
`EXTERNAL_SDKS {"ok":true, ..., "summary":{"checks":84,"passed":84,"failed":0}, ...}`: manifest schema and portable paths,
SHA-256/size and aggregate integrity for 139/3/27 files, explicit export targets, no workspace resolution, isolated
typecheck and runs outside the repository, and the client/UI/plugin examples verified. `tests/scripts/VerifyExternalSdks.test.ts`
ran 27 pass / 0 fail (116 expects, 57.85s) in `work/verify-external-sdks-uamefM/VerifyExternalSdks-test.log`; the verifier
was committed as `e040d40c7` (10:56:56Z).

**Verified offline CLI walkthrough at `be520f7ee`.** `work/wave6-cli-empty-walkthrough-20261228T1102Z/walkthrough.log`
(11:06Z) records: `plugin create example` writing `package.json`, `plugin.json`, `src/index.ts` and `tsconfig.json`;
`plugin validate` `ok: true`, `diagnostics: []`, exit 0; `plugin build` exit 0 with `plugin.json` sha256 `94a8b0fb…` and
`index.js` sha256 `9c281580…`; `plugin install` exit 0 into `installed/example`; the first `plugin test` attempt exited 1 on
a missing offline `@deepseek-ai/cosmokit` copy and the retry after adding the offline prerequisite copies exited 0
(`ok: true`, `status: "active"`, `grants: ["hooks_gate"]`, `disposed: true`); the installed-artifact verification exited 0
(SDK and Cordis resolve from the fixture `node_modules` only, no symlinks, default-closed without a grant, active with user
trust and the gate under a test-only grant, hook removed on unmount); `plugin uninstall` exit 0 removed the installed
package. Commit `be520f7ee` (11:09:11Z) documents this verified walkthrough and its offline prerequisites in
`examples/plugin/README.md` and reuses the core timeout helper; `work/wave6-cli-followup-focused2.log` is 56 pass / 0 fail
(304 expects, 6 files, 11:08:59Z) and `work/wave6-cli-followup-typecheck2.log` is clean `tsc --noEmit`. The walkthrough
covers the offline local workflow only; live host/desktop reload and browser use are not part of it.

**Pending gates (explicitly open).**
- Full golden: only the partial fast `G00-typecheck`/`G00-guards` run at `1dc6a950d` is recorded; `golden` exited 1 and the
  report says `NOT A MERGE GATE`; live and app tiers were `NOT RUN`. The six inherited evidence-gate failures still need
  benchmark reports, and no golden/typecheck/guards rerun after `dc6a4242b` is recorded.
- Desktop/native: the Tauri/Rust desktop build and packaging, sidecar/desktop integration and native launches (WebView2,
  speech engine, computer-use) were not run or verified in these logs.
- Browser/live: live-tier model calls, browser/WebView2/Playwright paths and external Genspire integration remain pending.
- Other Wave 7 items not established by these logs: the full all-workspace lint/test/typecheck gate at latest HEAD, default
  `dist` and legacy release runs, and any external installation beyond the offline fixture checks above.

The historical text below is the Wave 0 baseline inventory; it intentionally preserves old `packages/plugin-*` references and counts as captured at `a3f6f42fc`.

## Wave 0 inventory (baseline a3f6f42fc)

Captured from git objects at `a3f6f42fc` (branch `sdk-plugin-consolidation`; parent `fcf0387c1`) using read-only manifest, export-map, script, config, guard and fixture inspection. No source was relocated and no install, compiler, golden run or guarded-text change was made for this capture. Working-tree changes owned by other waves are not part of this baseline.

Baseline counts match the plan: 57 package folders under `packages/*`, 4 apps under `apps/*`, and 33 official plugin folders (`packages/plugin-*` excluding `plugin-sdk` and `plugin-lint`). There are no `sdks/`, `plugins/`, `tooling/`, `examples/client`, `examples/plugin` or `examples/ui-plugin` folders, and no tracked `dist/`.

### SDK public entrypoints

| Package | Baseline location | Entrypoints (package exports) | Runtime identity / build notes |
|---|---|---|---|
| `@agent-harness/client-sdk` | `apps/agent-harness-client-sdk` (private, 0.1.0) | `.` -> `./src/index.ts`; `./testing` -> `./src/testing/index.ts`; `./*` -> `{ "repo": "./src/*.ts" }` | Browser-safe client (`createClient`, `createLocalClient`, `createAiClient`, types, `testing/FakeDispatch`). Dependencies: `@agent-harness/openrouter`, `@agent-harness/protocol`, `zod`. `tsconfig.json` extends root base with `lib: ["ESNext", "DOM"]`, `types: []`. No release script. |
| `@agent-harness/plugin-sdk` | `packages/plugin-sdk` (private, 0.1.0) | `.` -> `./src/index.ts`; `./*` -> `{ "repo": "./src/*.ts" }` | Authoring barrel re-exporting kernel `Authoring` (`Service`, `Context`, `definePlugin`, `PluginCapability`, `registerHook`, `registerAssignmentOptions`), core Clock/Authoring, agent/protocol/project-git/sessions/storage. Runtime helpers: `Wave4`, `Providers` (`configureHostLimits`, `setDefaultRunningDelegates`, `setMaxModelStreams`), `Wave7` (`configurePluginDataAccess`, `dataOf`), `Wave8`/`Wave8Host` (`configureWave8Host`, `HostedTool`, `AiToolUnion`, `AiToolFiles`). Type-only host-binding contracts: `Wave5`, `Wave6`, `Wave9` (`UiHostBindings`, `MarketplaceHostBindings`, `CouncilHostBindings`, `TaskBoardHostBindings`). Dependencies: 9 workspace engine packages (`agent`, `core`, `harnesses`, `kernel`, `project-git`, `protocol`, `script-runner`, `sessions`, `storage`). Release: `bun run build:plugin-sdk` -> `dist/plugin-sdk`. |
| `@agent-harness/ui-sdk` | `packages/ui-sdk` (private, 0.1.0) | `.`, `./Build`, `./BuildCli`, `./Factory`, `./Components`, `./Declarations`, `./Template` (all `./src/*.ts`); `./*` -> `{ "repo": "./src/*.ts" }` (`Members` is reached through the wildcard) | Browser UI module types and host-injected components (`globalThis.__AGENT_HARNESS_UI__`), `buildUiModule`, CLI `BuildCli`, declaration generation, templates (`templates/module`, `templates/composer`). No runtime dependencies; devDependencies `@types/bun`, `@types/react 19.3.3`, `react 19.3.1`, `typescript`. No release script. |
| `@agent-harness/plugin-lint` | `packages/plugin-lint` (private, 0.1.0) | `.` -> `./src/index.ts`; `./*` -> `{ "repo": "./src/*.ts" }` | Engine/plugin/manifest linter (`Cli.ts`, `Engine.ts`, `Manifest.ts`, `Plugin.ts`, `Scan.ts`, `Baseline.ts`). Dependency: `@agent-harness/kernel` (workspace). devDependency: `typescript-ast` (`npm:typescript@5.9.3`). No `plugin.json`; not a plugin peer. Release: `bun run build:plugin-lint` -> `dist/plugin-lint`. |

### Builds and release mechanisms

| Producer | Baseline inputs / paths | Output and checks |
|---|---|---|
| Root workspace build/typecheck | `package.json` workspaces `["packages/*", "apps/*"]`; `pretypecheck` runs `scripts/EnsureWorkspace.ts`; `typecheck` runs `tsc --noEmit` then `bun run --filter "./packages/*" --sequential typecheck` and `bun run --filter "./apps/*" --sequential typecheck` | Root `tsconfig.json` includes `tests`, `examples`, `scripts`, `apps/agent-harness-app/src/env.d.ts`. `tests/guards/WorkspaceLinks.test.ts` checks workspace links; baseline `EnsureWorkspace.workspacePackages` scans each `/*` parent listed in root `workspaces`. |
| `scripts/PluginSdkRelease.ts` (`build:plugin-sdk`) | `SDK_ENTRY = "packages/plugin-sdk/src/index.ts"`; declaration inputs imported from `packages/plugin-sdk/{ProviderDeclarations.ts,Wave4Declarations.ts,Wave5Declarations.ts}`; `scripts/PluginSdkDeclarations.ts` roots `packages/core/src/Authoring.ts`, `packages/core/src/models/Cards.ts`, `packages/agent/src/Authoring.ts`, `packages/plugin-sdk/src/Wave5.ts`..`Wave9.ts`, `packages/storage/src/Storage.ts`; `scripts/PluginSdkWave6Declarations.ts` reads `packages/plugin-sdk/src/{Wave6,Wave7,Wave8,Wave9}.ts` and `packages/storage/src/Storage.ts` | Writes `dist/plugin-sdk/index.js` (Bun.build, target bun, esm, `external: ["@deepseek-ai/cordis"]`, `define: { SDK_MODULES_ONLY: "true" }`, metafile checked by `scripts/PluginSdkIsolation.ts`), `index.d.ts` (self-contained; external specifiers reported as `zod`, `zod/v4/core`, `@modelcontextprotocol/sdk/client/index.js`, `react`, `@deepseek-ai/cordis`), `package.json` (`exports["."]` types/default; dependencies `@types/react`; peerDependencies cordis `^4.1.0`, zod `^4.6.7`, `@modelcontextprotocol/sdk` `^1.32.2`). Current output folder `dist/plugin-sdk`, not the plan's `dist/sdks/plugin-sdk`. |
| `scripts/PluginLintRelease.ts` (`build:plugin-lint`) | Entry `packages/plugin-lint/src/Cli.ts` | Writes `dist/plugin-lint/index.js` (minified bun esm) and `dist/plugin-lint/package.json` (`bin: "./index.js"`). |
| `scripts/PluginRelease.ts` | Plugin folder argument (`packages/plugin-<id>` in current docs/REDME usage) | Writes `dist/plugins/<id>/` with `plugin.json` (`entry: "index.js"`), bundled `index.js`, optional `styles.css`; validates via kernel `loadPluginManifest`; prints sha256 per file. README example: `bun scripts/PluginRelease.ts packages/plugin-clock`. |
| `scripts/PluginSdkTypesCheck.ts` | Baseline `CONSUMERS` hardcodes 33 entries `{ name, source: "packages/plugin-<id>/src" }`; reads `packages/plugin-models/package.json` and `packages/plugin-extractors/node_modules`; temporary consumer under `work/plugin-sdk-types-*` | Releases SDK into temporary `node_modules/@agent-harness/plugin-sdk`, links Cordis/fflate/zod/ajv/MCP SDK/unpdf/fast-xml-parser/Bedrock/@types/react/react, copies each plugin's `src`, runs `tsc --noEmit` per consumer (60 s per process). |
| `scripts/PluginSdkWave7Check.ts`, `PluginSdkWave8Check.ts`, `PluginSdkWave9Check.ts`, `PluginSdkWave9Inventory.ts` | Wave7/8: reads installed `node_modules/@agent-harness/plugin-<name>/src` then falls back to `packages/plugin-<name>/src`; writes `packages/plugin-sdk/.wave7-check` / `.wave8-check`. Wave9 inventory reads installed package manifests/exports for `ui`, `marketplace`, `council`, `task-board` and `packages/host/src/WaveNineBindings.ts`; Wave9 check reads `packages/plugin-sdk/src/{index,Wave9}.ts`, host bindings and writes `packages/plugin-sdk/.wave9-check` | Isolated strict declaration checks; reject private installed imports; verify four nonempty Wave 9 host binding objects and installed `HostBindings` package exports. |
| `scripts/BuildSidecar.ts` and desktop/app packaging | `packages/core/src/Workers.ts` `WORKERS` sources (`packages/plugin-extractors/src/Worker.ts`, `packages/sessions/src/search/GrepWorker.ts`, `packages/core/src/StallWatchdogWorker.ts`); entry `apps/agent-harness-api/src/Sidecar.ts`; API `package.json` build script uses `src/Sidecar.ts dist/agent-harness-api --minify --registered-workers`; `apps/agent-harness-app/scripts/PrepareSidecar.ts` copies `config/plugins.desktop.yaml`, model files and prompt file and runs `BuildSidecar.ts`; `scripts/PluginDataLive.ts` passes `--worker packages/plugin-extractors/src/Worker.ts`; `scripts/PackageEngine.ts` `ENGINE_WORKER_ENTRY = "packages/host/src/speech/EngineWorker.ts"` | Bundles sidecar plus registered worker entries (`Worker`, `GrepWorker`, `StallWatchdogWorker`) and speech engine worker. `packages/host/src/speech/ChildEngine.ts` resolves `./EngineWorker.ts` relative to itself. |
| Root plugin scripts / CLI | `lint:plugins` = `bun packages/plugin-lint/src/Cli.ts engine .`; `test:plugin-lint` runs four guard tests; CLI plugin surface currently only `plugins ls` (`apps/agent-harness-cli/src/commands/Plugins.ts`); CLI also has `Ui` and `Marketplace` commands | No `build:client-sdk`, no `build:ui-sdk`, no CLI `plugin create/validate/test/build/install/dev`, no `dist/manifests/compatibility.json`. `packages/plugin-lint/src/Engine.ts` discovers only `packages/*` and `apps/*`; `COMPOSITION_DIRS` is `packages/host`, `apps/agent-harness-app`, `apps/agent-harness-cli`, `apps/agent-harness-api`; `roleOf` treats folder prefix `plugin-` (excluding `plugin-sdk`, `plugin-lint`) as plugin; SDK version is read from `packages/plugin-sdk/package.json`. `tests/guards/plugin-lint-baseline.json` is `[]`. |

### Host binding and worker paths

Host bindings:

- `packages/host/src/PluginBindings.ts` is the composition binding root. It calls `configureSharedModules`, `configureHostLimits`, `configureWave8Host`, `configureProviderBindings`, `configureSeamBindings`, `configureDataBindings`, `configurePluginDataAccess`, `configureToolBindings`, `configureAgentBindings`, `configureMcpBindings`, `configureScriptToolsBindings`, `configureUiBindings`, `configureMarketplaceBindings`, `configureCouncilBindings` and `configureTaskBoardBindings`.
- `hostBindingModule(packageName)` uses `Bun.resolveSync(packageName, import.meta.dir)`, then probes `join(dirname(root), "HostBindings.ts")`. The shared-module callback list is `plugin-providers`, `plugin-seams`, `plugin-data`, `plugin-tools`, `plugin-agent`, `plugin-mcp`, `plugin-script-tools`, `plugin-ui`, `plugin-marketplace`, `plugin-council`, `plugin-task-board`. This assumes the source layout `packages/plugin-<id>/src/index.ts` with `src/HostBindings.ts` beside it; released bundles contain only `index.js` and no `HostBindings.ts`, so the callback returns `undefined` there (`configuredSharedModules` stays inert).
- `HostBindings.ts` exists in 11 plugin packages: `agent`, `council`, `data`, `marketplace`, `mcp`, `providers`, `script-tools`, `seams`, `task-board`, `tools`, `ui`. Only `council`, `data`, `marketplace`, `mcp`, `script-tools`, `task-board`, `tools`, `ui` publish a `./HostBindings` export.
- `packages/host/src/WaveFiveBindings.ts` and `WaveSixBindings.ts` supply data/tools and agent/MCP/script-tools bindings. `packages/host/src/WaveNineBindings.ts` supplies original values for `UiHostBindings`, `MarketplaceHostBindings`, `CouncilHostBindings` and `TaskBoardHostBindings` declared in `packages/plugin-sdk/src/Wave9.ts`; it imports from agent/core/kernel/protocol/sessions, plugin-agents/mcp/prompts/seams/secrets/skills/tools, and `@agent-harness/ui-sdk/{Factory,BuildCli,Declarations,Template}`. `scripts/PluginSdkWave9Inventory.ts` requires each binding as an explicit `satisfies` object literal of original named imports.
- `packages/plugin-sdk` host-injected surfaces fail closed before bootstrap: `configureHostLimits` (`HostLimits.ts`), `configurePluginDataAccess`/`dataOf` (`PluginDataAccess.ts`), `configureWave8Host` (`Wave8Host.ts`). Release build uses `SDK_MODULES_ONLY` so `setDefaultRunningDelegates`/`setMaxModelStreams` come from the host, not a second SDK state copy.
- Compiled sidecar module map: `apps/agent-harness-api/src/Modules.ts` statically imports and registers bundled plugin entries by package specifier (including `@agent-harness/plugin-clock/System`, `@agent-harness/plugin-clock/Manual`, `@agent-harness/plugin-council/Council`) plus `@agent-harness/host/PluginBindings`; `apps/agent-harness-api/src/ConsumerPlugins.ts` contains the clock row. `config/plugins.desktop.yaml` and `config/plugins.consumer.yaml` use package specifiers. `packages/host/package.json` declares workspace dependencies on `plugin-sdk`, `ui-sdk` and most plugins; `apps/agent-harness-api/package.json` depends on all bundled plugins; `apps/agent-harness-app/package.json` depends on `client-sdk` and `plugin-council` (plus workspace `task-board`).

Workers:

- `packages/core/src/Workers.ts`: `WORKERS` names `extractor` (`source: "packages/plugin-extractors/src/Worker.ts"`, `bundled: "Worker"`, `sibling: "ExtractWorker.ts"`), `grep` (`packages/sessions/src/search/GrepWorker.ts`) and `stall_watchdog` (`packages/core/src/StallWatchdogWorker.ts`). `findWorker` honours `AGENT_HARNESS_WORKER_<ID>`, embedded URLs, or `<bundled>.js`/sibling beside the importer; missing-worker error points at `--registered-workers`.
- `packages/plugin-extractors/src/Worker.ts` imports `registerWorkerExtractors` and `startExtractWorker` from `@agent-harness/plugin-sdk`; `packages/plugin-extractors/package.json` exports `./Worker` -> `./src/Worker.ts`. `packages/sessions/src/files/ExtractWorker.ts` also calls `startExtractWorker`. Plugin SDK exports the worker registration helpers; importing the SDK itself starts no worker.
- `packages/plugin-lint/src/Manifest.ts` treats a `./Worker`/`*Worker` export as a worker entrypoint and reports `worker-export-unresolved` when its target is missing; `tests/guards/LintManifest.test.ts` exercises that rule.
- UI module builds are a child-process path, not a Bun Worker: `packages/plugin-ui/src/Check.ts` calls `resolveUiBunExecutable` and `uiModuleBuildCli()` (via host bindings), which resolves `packages/ui-sdk/src/BuildCli.ts` from `uiSdkRoot()`. `packages/ui-sdk/src/Template.ts` defaults root to `join(import.meta.dir, "..")` (with `AGENT_HARNESS_UI_SDK_DIR` override); `BuildCli.ts` defaults to `resolve(import.meta.dir, "..")`, writes a temporary tsconfig mapping `@agent-harness/ui-sdk` to `<root>/src/index.ts` and React types, and spawns `bun x tsc`; `Build.ts` bundles browser UI modules with shims for React/JSX/`@agent-harness/ui-sdk` and forbids `@agent-harness/client-sdk`, `@tauri-apps/*`, `react-dom` and Node builtins; `Members.ts` reads `<uiSdkRoot>/src/index.ts` (or env override).

### Plugin capabilities and manifests

`packages/kernel/src/Capabilities.ts` defines `PluginCapability` with 29 wire values: `contribute_tools`, `contribute_skills`, `contribute_agents`, `contribute_commands`, `contribute_ui`, `contribute_prompts`, `hooks_observe`, `hooks_gate`, `turn_tools`, `assignment_options`, `delegate_options`, `data`, `files`, `vectors`, `events_publish`, `events_subscribe`, `native`, `network`, `fs`, `secrets`, `browser_automation`, `computer_automation`, `dictation`, `invoke_models`, `spawn_subagents`, `spawn_delegates`, `mcp_servers`, `replace_prompt`, `replace_seam`. All 33 plugin manifests use a subset of these; `reports` below are manifest values at baseline.

All 33 plugin packages declare peerDependencies `@agent-harness/plugin-sdk ^0.1.0` and `@deepseek-ai/cordis` (mixed `^4.1.0` / `~4.1.0`), plus devDependencies (`@types/bun`, `typescript`, often `@deepseek-ai/cordis 4.1.0`; `task-board` additionally declares `react`/`@types/react`; `mcp` additionally declares `@modelcontextprotocol/sdk` as dev-only). The table lists non-workspace runtime `dependencies` only. Manifest ids equal the folder suffix; every manifest omits `kind` and `trust`.

| Plugin suffix | Manifest capabilities (union) | Manifest entries (name; capabilities if narrower/different) | Third-party runtime deps |
|---|---|---|---|
| `agent` | — | — (no `entries`) | — |
| `agents` | `contribute_agents` | `agents-directory`; `contribute_agents` | `fflate@0.8.2` |
| `auth` | — | `auth` | `zod@^4.6.7` |
| `browser-tools` | `turn_tools`, `browser_automation` | `browser-tools`; both | `zod@^4.6.7` |
| `capability-sample` | `hooks_gate`, `turn_tools`, `events_publish`, `events_subscribe:plugin.capability-sample.*`, `hooks_observe` | `capability-sample` (first four); `capability-sample-probe` (`hooks_observe`) | — |
| `clock` | — | `clock-system`, `clock-manual` | — |
| `code-graph` | `contribute_tools` | `code-graph`; `contribute_tools` | — |
| `code-review` | `contribute_tools` | `code-review`; `contribute_tools` | — |
| `commands` | `contribute_commands` | `commands-client`, `commands-debug`, `commands-files`, `commands-memory`, `commands-models`, `commands-sessions`, `commands-turns`; `contribute_commands` each | — |
| `computer-tools` | `turn_tools`, `computer_automation` | `computer-tools`; both | `zod@^4.6.7` |
| `computer-use-dictation` | `events_publish` | `computer-use-dictation`; `events_publish` | — |
| `council` | `contribute_commands`, `invoke_models`, `spawn_subagents` | `council`; all three | `zod@^4.6.7` |
| `data` | — | `data` | — |
| `dictation` | `dictation` | `dictation`; `dictation` | — |
| `extractors` | — | — (no `entries`; exports `./Worker`) | `fast-xml-parser@4.5.7`, `fflate@0.8.2`, `unpdf@2.2.1` |
| `harnesses` | — | `agent-harness`, `claude_code`, `pi`, `codex`, `grok`, `antigravity`, `harness-router` | — |
| `issue-gate` | `hooks_gate`, `assignment_options` | `issue-gate`; both | — |
| `marketplace` | `contribute_commands`, `contribute_skills`, `contribute_prompts`, `contribute_agents` | `bundles-directory` (skills/prompts/agents); `marketplace` (`contribute_commands`) | `fflate@0.8.2`, `zod@^4.6.7` |
| `mcp` | `contribute_tools`, `contribute_commands` | `mcp-servers`; both | `zod@^4.6.7` |
| `models` | `contribute_tools` | `models-catalogue` (no caps), `models-inline` (no caps), `models-tools` (`contribute_tools`) | `@aws-sdk/client-bedrock-runtime@3.1181.0`, `zod@^4.6.7` |
| `notes-data` | — | `notes-data` | — |
| `projects` | — | `projects` | — |
| `prompts` | `contribute_prompts`, `contribute_tools` | `prompts-directory`, `prompts-tools` (`contribute_tools`), `user-prompts-directory`, `user-prompts-examples`; prompts entries `contribute_prompts` | — |
| `providers` | — | `provider-anthropic`, `provider-bedrock`, `provider-fake`, `provider-google`, `provider-local`, `provider-ollama`, `provider-openai`, `provider-openrouter`, `provider-stress`, `stress-door` | `zod@^4.6.7` |
| `script-tools` | `contribute_tools`, `hooks_gate`, `turn_tools` | `script-tools`; all three | `ajv@^8.20.0`, `zod@^4.6.7` |
| `seams` | — | `access`, `embedding`, `extractors`, `files`, `localTranscriber`, `screen`, `tenant`, `traceStore` | `zod@^4.6.7` |
| `secrets` | — | — (no `entries`) | `zod@^4.6.7` |
| `skills` | `contribute_tools`, `contribute_skills`, `contribute_commands` | `skills-directory` (skills), `skills-authored` (all three), `skills-internal` (skills/commands) | — |
| `storage` | — | `storage` | — |
| `task-board` | `contribute_tools`, `contribute_skills`, `contribute_ui`, `hooks_gate`, `assignment_options` | `task-board`; all five | `zod@^4.6.7` |
| `tools` | `contribute_tools` | `tools-builtin`, `tools-assignments`, `agent-talk`, `tools-delegates`, `tools-files`, `tools-issues`, `delegate-talk`, `tools-runtime`, `tools-memory`, `tools-timers`, `tools-worktrees`; `contribute_tools` each | `zod@^4.6.7` |
| `trace` | — | `trace-archive` | `zod@^4.6.7` |
| `ui` | `contribute_ui`, `contribute_tools` | `ui-directory`, `ui-plugins` (`contribute_ui`), `ui-tools` (`contribute_tools`) | — |

### Clock (batch 3A priority)

- Identity: `@agent-harness/plugin-clock`, folder `packages/plugin-clock`, manifest `plugin.json` id `clock` (title "Clock", category `other`, version 0.1.0, capabilities `[]`, entries `System` -> `clock-system` and `Manual` -> `clock-manual`).
- Entrypoints: exports `.` -> `./src/index.ts` (re-exports `manualClock`, `ManualClockService`, `IManualClockOptions`, `systemClock`, `SystemClockService`), `./System` -> `./src/System.ts`, `./Manual` -> `./src/Manual.ts`.
- Runtime: `System.ts` and `Manual.ts` import `Service`, `definePlugin` and `SystemClock`/`ManualClock` from `@agent-harness/plugin-sdk`, implement `IClockService` (`now`, `sleep`; manual also `advance`, `timeZone`, `sleeps` and options `start`/`timeZone`), and register `clock-system`/`clock-manual` with capabilities `[]`. No `HostBindings.ts`, no worker, no UI, no plugin data.
- Dependencies: peer `@agent-harness/plugin-sdk ^0.1.0`, `@deepseek-ai/cordis ^4.1.0`; dev `@types/bun`, `typescript`; standalone `tsconfig.json` with `customConditions: ["repo"]`.
- Wiring: `apps/agent-harness-api/src/Modules.ts` imports both `plugin-clock/System` and `plugin-clock/Manual`; `apps/agent-harness-api/src/ConsumerPlugins.ts` has the clock row; `config/plugins.yaml` uses relative `./packages/plugin-clock/src/System.ts` (comment names `./packages/plugin-clock/src/Manual.ts` for tests); `config/plugins.consumer.yaml` and `config/plugins.desktop.yaml` use `@agent-harness/plugin-clock/System`; scripts/tests use `@agent-harness/plugin-clock/{System,Manual}`. BDD fixtures `tests/bdd/plugins/EndToEnd/EndToEnd.feature` and `tests/bdd/plugins/EndToEnd/KernelLive.feature` hardcode `$REPO/packages/plugin-clock/src/Manual.ts` (3 occurrences).
- Release/guard surfaces: `scripts/PluginSdkTypesCheck.ts` consumer `clock` -> `packages/plugin-clock/src`; `tests/guards/LintManifest.test.ts` builds a Clock-shaped fixture; `tests/guards/PublicSurface.test.ts` imports `plugin-clock/System` in an isolated consumer and boots the row; `tests/guards/PluginSdk.test.ts` symlinks `ROOT/packages/<pkg>` and lists `SystemClock`/`ManualClock` in the exact SDK runtime export set; `tests/guards/PluginFolders.test.ts` checks the folder/manifest; `tests/guards/NoNewDependency.test.ts`/`dependencies-recorded.json` key `packages/plugin-clock`; `tsconfig.base.json` maps `@agent-harness/plugin-clock/*`; `packages/plugin-clock/README.md` documents release via `bun scripts/PluginRelease.ts packages/plugin-clock`.
- Clock path blockers: `config/plugins.yaml` relative row/comment, BDD feature `$REPO/packages/plugin-clock` literals, `tsconfig.base.json`, root workspaces/lock/links, `scripts/PluginSdkTypesCheck.ts` source path, guards listed above (`Imports.ts`/`SourceScan.ts` package discovery, `PublicSurface`, `PluginSdk`, `PluginFolders`, `NoNewDependency`/recorded deps, `PluginSdkIsolation` regex), and plugin README usage. Package-specifier consumers (`config/plugins.{consumer,desktop}.yaml`, API module map, tests) are path-neutral.

### Council (batch 3G priority: host binding and browser case)

- Identity: `@agent-harness/plugin-council`, folder `packages/plugin-council`, manifest `plugin.json` id `council` (category `review`, version 0.1.0, capabilities `contribute_commands`, `invoke_models`, `spawn_subagents`; entry `Council` -> name `council` with the same three capabilities).
- Entrypoints: exports `.` -> `./src/index.ts`, `./Council` -> `./src/Council.ts`, `./Ui` -> `./src/Ui.ts`, `./HostBindings` -> `./src/HostBindings.ts`. `index.ts` re-exports `Ui`, `referenceSchema`, port types, `CouncilRunner`, `CouncilConversation`, run types, `configureCouncilBindings` and type `CouncilHostBindings`.
- Dependencies: runtime `zod@^4.6.7`; peers `@agent-harness/plugin-sdk ^0.1.0`, `@deepseek-ai/cordis ~4.1.0`; dev `@deepseek-ai/cordis 4.1.0`, `@types/bun`, `typescript`; standalone `tsconfig.json` with `customConditions: ["repo"]`.
- Server plugin: `Council.ts` imports runtime `AiCallerSchema`, `PluginCapability`, `definePlugin`, `dataOf` from `@agent-harness/plugin-sdk`; `inject: ["commands", "data"]`; declares data collections `presets`/`board-presets` (user scope, read_write API), `runs`/`rosters` (session scope, read API); registers `council:configure` (admin), `council` (write), `council:reply` (write), `council:stop` (write) and unmounts/remounts on lifecycle drain; reads host port `context.host.councilPort`.
- Host binding: `HostBindings.ts` exports `configureCouncilBindings`/`getCouncilBindings` and freezes 14 keys: `BuiltinTool`, `AI_REASONING_EFFORTS`, `AiAnswerSchema`, `aiReasoningEffortOf`, `answerResult`, `canonicalAgentId`, `checkAnswer`, `ContextReferenceKind`, `deferred`, `HARNESS_IDS`, `HARNESS_NAME`, `ISSUE_READ`, `newId`, `SKILLS_TOOL`. `configureCouncilBindings` validates atomically, cascades into the UI subset and preserves identities; `getCouncilBindings` throws before configuration. `UiBindings.ts` separately validates the 10-key browser UI subset (`councilUiBindingValidators`); `Config.ts` uses those bindings lazily in zod schema transforms and `readTools()`, and imports local `BrowserContracts.ts` (`DEFAULT_PROJECT_AGENT = "assistant"`) rather than the protocol/SDK constant. `Ui.ts`/`Config.ts` never read bindings at import time and are the browser-safe entry.
- Host/app wiring: `packages/host/src/WaveNineBindings.ts` exports `councilBindings` (with `satisfies CouncilHostBindings`); `packages/host/src/PluginBindings.ts` calls `configureCouncilBindings` and includes `plugin-council` in shared modules; host files (`BoundAgent`, `CouncilDelegate`, `CouncilMembers`, `CouncilPort`, `CouncilReferences`, `CouncilTurns`, `CouncilWorktrees`, `Host`, `Personalities`, `methods/Notifications`, `methods/PluginData`) import `@agent-harness/plugin-council` constants/types; `apps/agent-harness-api/src/SettingsTools.ts` imports the root and `Modules.ts` bundles `@agent-harness/plugin-council/Council`; `apps/agent-harness-app` depends on `@agent-harness/plugin-council` and many app files import `@agent-harness/plugin-council/Ui`; `config/plugins.desktop.yaml` and `config/plugins.consumer.yaml` mount `@agent-harness/plugin-council/Council`.
- Tests/guards: `tests/plugin-council/CouncilIsolation.test.ts` and `CouncilReadOnly.test.ts` import relative `../../packages/plugin-council/src/Config`; `tests/api/WaveNineBundled.test.ts`, `tests/api/SettingsTools.test.ts`, host/golden tests and app UI tests import package specifiers; `tests/guards/PublicSurface.test.ts` bundles `plugin-council/Ui` with Vite production browser conditions; `tests/guards/PluginSdkWave9*` inventory/check verifies installed `plugin-council/HostBindings` export and host binding shape; `scripts/PluginSdkTypesCheck.ts` consumer `council` -> `packages/plugin-council/src`; `scripts/golden/path-map.json` maps `packages/plugin-council/**` -> `G66`; `dependencies-recorded.json` key `packages/plugin-council`; `tsconfig.base.json` maps `@agent-harness/plugin-council/*`; README links `docs/COUNCIL.md`.
- Council path blockers: `tsconfig.base.json`, root workspaces/lock/links, `packages/plugin-council` direct relative test imports, `PluginSdkTypesCheck` source path, `dependencies-recorded.json`/path-map pattern, `PluginSdkWave9Inventory` installed-node_modules package resolution and `HostBindings` export, `PluginSdkIsolation` regex (must cover `plugins/*/src`), `Imports.ts` `packageFolders`/`pluginFolders` detection (target folder `plugins/council` lacks `plugin-` prefix), and host `hostBindingModule` sibling path. Config rows and app/API consumers use package specifiers.

### Dependencies and workspace coupling

- Root `package.json` workspaces are only `packages/*` and `apps/*`; root `dependencies` include `@agent-harness/client-sdk`, `@agent-harness/ui-sdk`, `@agent-harness/plugin-sdk`, all 33 plugin workspace packages and the core engine packages; `devDependencies` include `@agent-harness/plugin-lint` and `typescript-ast`.
- `bun.lock` (lockfile v2) stores workspace keys by repo-relative path (`"apps/agent-harness-api"`, `"apps/agent-harness-client-sdk"`, `"packages/plugin-clock"`, ...); `node_modules/@agent-harness/*` are symlinks/junctions into the current folders (`node_modules/@agent-harness/plugin-clock` -> `.../packages/plugin-clock`, `client-sdk` -> `.../apps/agent-harness-client-sdk`, etc.). Moving a folder requires refreshing workspace roots, lock entries and links without network/install regression.
- `tsconfig.base.json` baseline has 63 `paths` keys, including `@agent-harness/client-sdk/*` -> `./apps/agent-harness-client-sdk/src/*`, `@agent-harness/plugin-lint/*`, `@agent-harness/plugin-sdk/*`, `@agent-harness/ui-sdk/*`, all 33 `@agent-harness/plugin-<id>/*` -> `./packages/plugin-<id>/src/*`, plus two app aliases; `tests/guards/PublicSurface.test.ts` asserts the key list equals package names + app names + aliases.
- SDK/plugin dependencies: `packages/plugin-sdk` depends on 9 private workspace engine packages and declares no `@agent-harness/ui-sdk` dependency despite `Wave9.ts` type-importing `@agent-harness/ui-sdk` (`UiPluginApi`, `BuildCli`, `Template`, `Declarations`) and `UiHostBindings`; released declarations inline those shapes. `packages/ui-sdk` has no runtime `dependencies` and React is dev-only (host supplies one UI runtime object). `packages/plugin-lint` depends on `@agent-harness/kernel`; `apps/agent-harness-client-sdk` depends on `openrouter` and `protocol`. All 33 plugins declare SDK/Cordis peers and no plugin depends on another plugin package at runtime.
- App/host dependency edges: `packages/host` depends on `plugin-sdk`, `ui-sdk` and 25 `plugin-*` workspace packages; `apps/agent-harness-api` depends on the bundled plugins including `plugin-clock` and `plugin-council`; `apps/agent-harness-app` depends on `client-sdk` and `plugin-council`; `apps/agent-harness-cli` depends on `client-sdk`.

### Config, guards and fixtures

Config:

- `config/plugins.yaml` has 31 active relative rows `module: ./packages/plugin-*/src/*.ts` (plus comments naming `./packages/plugin-*`), covering clock (relative, batch 3A priority) and most engine plugins; package-specifier rows remain for council, browser-tools, computer-tools, dictation, computer-use-dictation and code-graph. `config/plugins.example.yaml` has 16 active relative rows plus commented relative rows. `config/plugins.desktop.yaml`, `config/plugins.consumer.yaml`, `config/plugins.experimental.yaml` and `config/profiles/stress-mock-wide/plugins.yaml` use package specifiers only. `apps/agent-harness-app/scripts/PrepareSidecar.ts` copies `config/plugins.desktop.yaml` into `src-tauri/resources/plugins.yaml` (and model/prompt files); generated `dist/` and `work/` are ignored by `.gitignore`.

Guards (baseline `bun run test:guards`; `bun run test:plugin-lint`; `bun run lint:plugins`):

- Workspace/package discovery: `tests/guards/Imports.ts` (`packageFolders()` scans only `packages/*`, `appFolders()` only `apps/*`, `isPluginFolder()` requires folder prefix `plugin-` and excludes `plugin-sdk`/`plugin-lint`, `entryNames()` reads `ROOT/packages`), `SourceScan.ts` (glob `{packages,apps}/*/src/**/*.ts`), `PluginFolders.test.ts` (`join(ROOT,"packages",folder,...)`, relative-escape regex requires `packages/` root, plugin `id` equals folder without `plugin-`), `PublicSurface.test.ts` (paths exact match; isolated consumer symlinks `ROOT/packages/<pkg>`; imports `plugin-clock/System`; bundles `plugin-council/Ui` with Vite), `BrowserSafeImports.test.ts` (resolves app imports to `ROOT/packages/<pkg>/src`), `WorkspaceLinks.test.ts` (`EnsureWorkspace`), `NoNewDependency.test.ts` (`packageDirs()` only apps/packages; `NEW_PACKAGES` lists `packages/plugin-sdk`, `packages/plugin-lint`, `packages/event-bus`, `packages/notifications`, `packages/webhooks`, `packages/project-git`; `dependencies-recorded.json` keyed by repo-relative dir for apps/packages/plugin dirs/ui-sdk/client-sdk).
- Source-scanning behavior guards use `SourceScan.sourceFiles()` (`{packages,apps}/*/src/**/*.ts`) or literal path prefixes, so anything moved into `sdks/*`, `plugins/*` or `tooling/*` drops out until Wave 1 updates discovery: examples include `LiteralGuards`, `StateMachineGuards`, `DuplicationGuard`, `EventCoverage`, `LayoutNoStorage`, `HardWiredUi`, `PluginAuditWritePath`, `PluginGrantsWritePath`, `PluginEventsOnlyService`, `ComputerToolsBoundary` (glob `packages/plugin-computer-tools/src/**/*.ts`), `BundleGuards` (spawn scan includes `packages/plugin-projects/src/`), `ShippedAssetParity` (pins `packages/plugin-skills/src/internal` vs `config/skills` and `packages/plugin-agents/src` vs `config/agents`).
- Plugin-lint guards: `EngineLint.test.ts`, `PluginLintFixtures.test.ts`, `PluginLintPolicy.test.ts`, `LintManifest.test.ts` import `../../packages/plugin-lint/src/*`; fixtures include temporary `packages/plugin-fixture`, `packages/plugin-sdk` and Clock-shaped package; `EngineLint.test` hardcodes `packages/core`, `packages/plugin-sdk`, `packages/plugin-lint`, `packages/plugin-projects`, `packages/host`, app composition dirs. `lint:plugins` baseline is `bun packages/plugin-lint/src/Cli.ts engine .`; `plugin-lint-baseline.json` is empty (`[]`); `tests/guards/ratchet-exceptions.json` has path-keyed entries for `apps/agent-harness-client-sdk/src/{AgentError,Client,Socket,Types}.ts`, `packages/ui-sdk/src/{BuildCli,Members,Template}.ts`, `packages/plugin-skills/src/Directory.ts` and `packages/plugin-tools/src/Runtime.ts` (ratchets may only shrink; moving needs rekeying, not relaxation).
- SDK guards: `tests/guards/PluginSdk.test.ts` imports relative `../../packages/plugin-sdk/src/{HostLimits,Providers}` and `../../packages/agent/src/Slots`; symlinks every `packages/*` into a temp consumer; checks the exact runtime export list (including `SystemClock`, `ManualClock`), release metadata (`zod`, `zod/v4/core`, MCP SDK, React types, Cordis), forbidden SDK build inputs (paths like `packages/plugin-sdk/src/index.ts`, `packages/plugin-data/src/DataService.ts`, `packages/host/...`, `node_modules/...`), release writes and isolated typecheck (`verifySdkTypes`). `PluginSdkGeneration.test.ts` passes `packages/plugin-sdk/.{storage,harness,wave9}-check` to ts programs. `PluginSdkWave7/8/9.test.ts` read/write relative `packages/plugin-sdk/src/...` and `.waveN-check` and invoke the check scripts; `scripts/PluginSdkIsolation.ts` forbids `packages/plugin-(?!sdk/)[^/]+/src/` (plus host/runtime/ORM/AWS/Cordis patterns). `scripts/PluginSdkTypesCheck.ts` baseline `CONSUMERS` has 33 `packages/plugin-<id>/src` entries; comment still says Clock/Wave 2 while list is all 33. `tests/guards/evidence-gate.json` remains at the inherited six failures named in the plan; no guarded text was touched.
- Golden path selection: `scripts/golden/path-map.json` has path-specific rules mentioning `packages/plugin-*` (14 rules including `packages/plugin-council/**` -> `G66`, providers, storage, data, mcp, skills, projects, extractors, agents, tools, script-tools, issue-gate, ui), `packages/ui-sdk/**` -> `G00-app`/`G00-typecheck`, and `apps/agent-harness-client-sdk/**` -> `G41`/`G00-typecheck`. Moving those folders changes which golden IDs are selected unless patterns are updated.

Fixtures and direct source-path consumers:

- Guard fixtures: `tests/guards/PluginLintFixtures.test.ts` (temp plugin + `SDK_STUB`), `LintManifest.test.ts` (Clock-shaped fixture), `PluginLintPolicy.test.ts` (Clock-named policy fixtures), `EngineLint.test.ts` (temp `packages/plugin-fixture` and `packages/plugin-sdk`), `tests/guards/plugin-lint-baseline.json` (`[]`), `dependencies-recorded.json`, `ratchet-exceptions.json`.
- UI fixtures/templates: `tests/ui-sdk/fixtures/{Hello,Tauri}.tsx`; `tests/ui-sdk/Declarations.test.ts` imports `../../packages/ui-sdk/src/{Components,Declarations,Template}`; other `tests/ui-sdk/*.test.ts` import package subpaths; `tests/app/ModulesUi.tsx` imports `../../packages/ui-sdk/src/Components`; `packages/ui-sdk/templates/{module,composer}/package.json` declare `@agent-harness/ui-sdk: "0.1.0"`; `config/skills/agha-ui-plugin` is duplicated under `packages/plugin-skills/src/internal/agha-ui-plugin` (`.tsx` stored as `.tsx.txt`) and `tests/guards/ShippedAssetParity.test.ts` enforces exact parity; `config/skills/Texts.ts` has a triple-slash reference `../../packages/plugin-skills/src/Markdown.d.ts`.
- Other direct relative source imports found in tests/fixtures: `tests/plugin-council/*.test.ts` (`../../packages/plugin-council/src/Config`), `tests/app/CapabilitySampleRefresh.test.ts`, `tests/host/fixtures/CapabilitySamplePath.ts`, `tests/host/CapabilitySample*.test.ts`, `tests/code-review/*.test.ts` and `tests/code-review/evals/**`, `tests/marketplace/*.test.ts`, `tests/plugins/*.test.ts`, `tests/host/IssueGatePlugin.test.ts`, `tests/host/PluginDelegates.test.ts`, `tests/host/CompiledOptions.test.ts`; BDD feature files use `$REPO/packages/plugin-*` literals across `tests/bdd/plugins/EndToEnd/{EndToEnd,KernelLive}.feature` (clock Manual), `FullLoop/{CliHarnesses,CodexHarness,CompactionSessions,SessionTrace}.feature`, `Harnesses/{Antigravity,Grok,Harnesses}.feature`, `LiveFixes/AgentModel.feature`, `Memory/Tool.feature`, `PromptsFixes/Session/Judge.feature`.
- Docs/README consumers: 32 plugin `README.md` files mention `packages/plugin-*`; key pages include `docs/PLUGINS.md`, `docs/PUBLIC_API.md`, `docs/PACKAGES.md`, `docs/CLIENT_SDK.md`, `docs/UI_PLUGINS.md`, `docs/COUNCIL.md`, `docs/CORDIS_PLUGIN_SYSTEM.md`; `packages/plugin-sdk/README.md` documents the `dist/plugin-sdk` release and `scripts/PluginSdkWave6Declarations.ts`; `docs/specs/README.md` already indexes this spec.

### Physical path blockers

| Area | Baseline literal / assumption | Move impact |
|---|---|---|
| Workspace roots, lock and links | `package.json` workspaces `["packages/*", "apps/*"]`; `scripts/EnsureWorkspace.ts` scans only each `/*` parent; `bun.lock` workspace keys are repo-relative paths; `node_modules/@agent-harness/*` symlinks/junctions point into `packages/` and `apps/` | `sdks/*`, `plugins/*`, `tooling/*` are not workspace packages until Wave 1 adds roots and refreshes lock/link metadata; offline/no-install constraint makes link refresh a gated step. |
| TypeScript paths | `tsconfig.base.json` maps every package/app path (63 keys), including `apps/agent-harness-client-sdk`, `packages/{plugin-sdk,ui-sdk,plugin-lint}` and all 33 `packages/plugin-*`; `PublicSurface.test` asserts exact key equality | Every SDK/plugin/lint move needs path-map updates; the assertion fails on any stale or extra key. Plugin tsconfigs are standalone with `customConditions: ["repo"]`; SDK/lint configs extend root base (depth-compatible for target `sdks/`, `tooling/`). |
| Package/layout discovery | `tests/guards/Imports.ts` hardcodes `packages` and `apps`, `plugin-` folder prefix and `ROOT/packages`; `SourceScan.ts` globs `{packages,apps}/*/src`; `PluginFolders.test.ts` checks `id === folder.slice("plugin-".length)`; `BrowserSafeImports.ts` resolves to `packages/<pkg>/src`; `plugin-lint/src/Engine.ts` discovers `packages/*`/`apps/*` only and hardcodes `COMPOSITION_DIRS` + `packages/plugin-sdk/package.json` | Target `sdks/<sdk>`, `plugins/<id>` (no `plugin-` prefix) and `tooling/plugin-lint` are invisible/misclassified; all discovery, source guards, role checks and manifest-id checks need shared root discovery in Wave 1 before Wave 2/3 moves. |
| SDK release/check scripts | `PluginSdkRelease.ts` `SDK_ENTRY = packages/plugin-sdk/src/index.ts`; `PluginSdkDeclarations.ts` imports `../packages/plugin-sdk/*` and program roots under `packages/core|agent|plugin-sdk|storage`; `PluginSdkWave6Declarations.ts` path table includes `packages/plugin-sdk/src/Wave6..9.ts` and checks `/packages/`; Wave7/8/9 check dirs/fallbacks `packages/plugin-sdk/.waveN-check`, `packages/plugin-<name>/src`; `PluginSdkIsolation.ts` regex only matches `packages/plugin-.../src/`; `PluginLintRelease.ts` entry `packages/plugin-lint/src/Cli.ts`; root scripts `build:plugin-sdk`, `build:plugin-lint`, `lint:plugins` and `typecheck` filters | Moving SDK/lint breaks relative imports, TS project roots, output/check paths and isolation detection (especially `plugins/*/src` plugin implementation rejection). Output paths `dist/plugin-sdk` and `dist/plugin-lint` also differ from planned `dist/sdks/...`; no SDK/lint release compatibility manifest. |
| Host bindings and UI build | `PluginBindings.ts` `hostBindingModule` looks for `HostBindings.ts` beside resolved package root entry; `PluginBindings.ts` imports package names; `WaveNineBindings.ts` imports `@agent-harness/ui-sdk/{Factory,BuildCli,Declarations,Template}`; `ui-sdk/Template.ts`/`BuildCli.ts`/`Members.ts` root paths are relative to `import.meta.dir` or `AGENT_HARNESS_UI_SDK_DIR`; `plugin-ui/Check.ts` spawns `uiModuleBuildCli()` | Package-name imports are path-neutral but depend on workspace resolution and `exports["."]` -> `./src/index.ts`; released plugin bundles lack sibling `HostBindings.ts`; UI build assumes package folder contents (`src/`, `templates/`) and installed React types; moving `ui-sdk` intact keeps relative defaults but tests/host/config paths and template dependency names must resolve. |
| Worker and sidecar paths | `packages/core/src/Workers.ts` lists `packages/plugin-extractors/src/Worker.ts`; `scripts/PluginDataLive.ts` passes `--worker packages/plugin-extractors/src/Worker.ts`; `scripts/BuildSidecar.ts` joins `WORKERS.source` under `ROOT`; `apps/agent-harness-app/scripts/PrepareSidecar.ts` runs `BuildSidecar.ts`; `scripts/PackageEngine.ts` uses `packages/host/src/speech/EngineWorker.ts`; plugin-lint manifest treats `./Worker` export specially | Moving `plugin-extractors` to `plugins/extractors` requires updating `WORKERS[].source` and `PluginDataLive` `--worker` path; built worker basename `Worker.js` and `./Worker` export remain valid; sidecar host packaging paths under `packages/host` and `apps/` stay unless composition moves (plan keeps `apps/`). |
| Config rows and BDD literals | `config/plugins.yaml` 31 active relative `./packages/plugin-*.ts` rows (clock line 21) and `config/plugins.example.yaml` 16; BDD feature files `$REPO/packages/plugin-*` literals across clock, harnesses, tools and prompts features | Relative rows break when plugin folders move to `plugins/<id>`; convert to package specifiers/module names or update paths in Wave 1/3. Package-specifier configs and API `Modules.ts` are unaffected by folder moves once workspace links resolve. |
| Guards, ratchets and golden map | `dependencies-recorded.json` path keys (all plugin dirs + `packages/ui-sdk` + `apps/agent-harness-client-sdk`); `ratchet-exceptions.json` path keys for client-sdk/ui-sdk/plugin-skills/plugin-tools; `path-map.json` rules for `packages/plugin-*`, `packages/ui-sdk/**`, `apps/agent-harness-client-sdk/**`; `PluginSdkGeneration`/`Wave7/8/9` generated check dirs; `PublicSurface`/`PluginSdk` symlink `ROOT/packages`; `PluginLint*` relative imports `packages/plugin-lint`; test direct relative imports (`tests/plugin-council`, `tests/ui-sdk/Declarations`, `tests/app/ModulesUi`, `tests/host/fixtures`, `tests/code-review`, `tests/marketplace`, `tests/plugins`), `ShippedAssetParity` `/packages/plugin-skills/src/internal` and `config/skills/Texts.ts` reference | Moving any owner requires rekeying path-keyed ratchets/dependencies and updating golden patterns, relative test imports, symlinks and parity roots without adding allowances or weakening evidence gate. |
| Release target artifacts absent | Baseline has `dist/plugin-sdk`, `dist/plugin-lint`, `dist/plugins/<id>` only; no `dist/sdks/*`, `dist/manifests/compatibility.json`, `build:client-sdk`, `build:ui-sdk`, plugin CLI lifecycle commands, or `examples/{client,plugin,ui-plugin}`; CLI plugin command surface is only `plugins ls` | Waves 4-6 remain open; Wave 0 records the gap rather than adding artifacts. External install verification cannot start until these exist. |

### Gaps and discrepancies observed

- Baseline commit is `a3f6f42fc` (plan commit on top of `fcf0387c1`); the counts in the plan (57 packages, 4 apps, 33 official plugins) match the checkout. `tests/guards/plugin-lint-baseline.json` is empty, consistent with the plan's empty lint allowance list.
- `packages/plugin-sdk/package.json` does not declare `@agent-harness/ui-sdk` even though `src/Wave9.ts` type-imports its subpaths; the release declarations inline those types. The release manifest declares `@types/react` as a dependency (not `react` as a peer) because the emitted declarations import React types; the peer-dependency guard treats `react` via `@types/react`.
- `scripts/PluginSdkTypesCheck.ts` header comment describes "Clock and Wave 2 consumers" while its baseline `CONSUMERS` list contains all 33 official plugin sources; the existing check is the precedence for per-plugin isolated compilation.
- `packages/plugin-council/src/Config.ts` imports `DEFAULT_PROJECT_AGENT` from local `BrowserContracts.ts` (`"assistant"`), duplicating the value exported by `@agent-harness/protocol`/SDK; its `HostBindings.ts` validates 14 keys while `UiBindings.ts` validates the 10-key browser subset. `packages/plugin-council/README.md` is a one-line pointer to `docs/COUNCIL.md`.
- `PluginSdkIsolation.ts` and `plugin-lint/src/Engine.ts` rely on the literal `packages/plugin-*` layout (and `plugin-lint` role detection on folder prefix `plugin-`); neither recognizes `sdks/*`, `plugins/*` (without prefix) or `tooling/*` yet. `tests/guards/Imports.ts`/`SourceScan.ts`/`NoNewDependency.ts` share the same `packages`/`apps` assumption.
- `hostBindingModule` resolves `HostBindings.ts` beside the package root entry only in source layout; released/bundled plugins have no `HostBindings.ts` beside `index.js`. The Wave 9 checks currently pass because they consume installed source packages; Wave 5 release verification will need a packaged-host binding path.
- No release producer exists for Client SDK or UI SDK, and no `dist/manifests/compatibility.json` exists; target `dist/sdks/{client-sdk,plugin-sdk,ui-sdk}` and CLI lifecycle commands are absent (only `plugins ls` exists).
- The six inherited evidence-gate failures listed in the plan were not re-run or altered in this Wave 0 capture; guarded text (`config/system_prompt.md`, agent instructions, `tests/guards/evidence-gate.json`) is unchanged. No compiler, golden, lint or install command was run for this inventory capture.
