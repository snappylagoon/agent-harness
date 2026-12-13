Status: UI and provider branches reviewed, verified, merged into main and activated in the native desktop on 2026-12-13.

# Shared theme, shell rail and hierarchy integration

## Reviewed inputs

| Branch | Reviewed head |
| --- | --- |
| shared-shadcn-tokens | b477a2f6272b5f85fea3bc56eeef2734f982e838 |
| shell-navigation-rail | 93967cf8fbc4d87d92d33d301b148de37e82add3 |
| projects-subagent-tree | 34737a90bd0455afc712e26c9a265ad11ba74752 |
| deepseek-openrouter-defaults | 05bdde9 |

## Reconciliation

- The rail retains Home, New session, Chats, Projects, Notifications and Settings, independent of the content sidebar.
- Chats and Projects share one scrolling session list; the bottom Agents pane, split handle and exclusive filters remain removed.
- The Projects selection test checks the retained project selector rather than the removed Agents pane.
- Sidebar navigation tests locate controls in the rail; hierarchy tests retain parent/child navigation and disclosure coverage.
- Documentation describes rail navigation, the inbox footer location and the single-list hierarchy together.
- The original theme values, runtime selection and shared token stylesheet remain intact.
- Provider integration had no conflicts; the three-offering catalogue, DeepSeek reasoning replay and trailing stream-usage fix were reviewed with their regression coverage and sanitized live-call evidence.

## Coordinator verification

Commands ran in the isolated integrate-ui-providers worktree, with task-local logs,
15-second progress, a five-minute per-command deadline and a two-minute stale-output
watchdog. No command went stale.

| Check | Result |
| --- | --- |
| bun install --frozen-lockfile | Passed; no lockfile change |
| App typecheck, including scripts and app tests | Passed |
| Combined shell/sidebar/hierarchy/notifications/subagent UI selection | 87 passed, 0 failed |
| Foundation, DockTheme, sidebar/scope/project/subagent/tab unit selection | 192 passed, 0 failed |
| bun run app:build | Passed |
| bun run test:guards | 43 passed, 0 failed |
| bun run docs:check | Passed, 58 documentation files before this evidence addition |
| git diff --check against the shared-theme base | Passed |

After adding the provider branch, root and app typechecks, production build,
43 guards and docs checks passed again. The combined core, OpenAI converter,
provider configuration, host model, desktop default and model/provider BDD
selection passed **1,165 tests across 67 files**, with zero failures. Provider
worker evidence proves real completion, streamed tool calls and continuations
for all three exact IDs, plus DeepSeek thinking replay and a fresh full desktop
plugin runtime; see [the provider report](DEEPSEEK_OPENROUTER_DEFAULTS.md).

The first combined UI selection had 86 passes and one failure: a rail assertion
expected the removed Agents region after selecting Projects. It was changed to
check project-selector visibility, and the same combined selection then passed.
Existing React act and production bundle-size warnings remain.

## Limits

- Worker browser evidence covers exact rail dimensions, expansion, tooltip suppression, mobile sheet behavior and curved branches in light/dark; the coordinator's combined verification above is automated UI/build verification.
- Worker reports identify unrelated baseline Settings/Webhooks expectations, header turn_in_flight fixture behavior and the broader Keymap storage guard; this integration does not claim a green full suite.
- The rail worker restarted its isolated Vite fixture after its stale watchdog fired; final worker cleanup removed the fixture. The coordinator's checks had no stale step.
- Live provider verification passed; embeddings and semantic/hybrid search remain disabled until an embedding provider is explicitly configured.

## Native activation

Main fast-forwarded to integration commit `7068597`. The existing checkout's
desktop processes were stopped, the compiled sidecar and bundled model resources
were rebuilt, and Tauri relinked and opened a fresh Agent Harness window. Both
provider credential names were present in the launch environment; no credential
values were printed. The new native sidecar returned HTTP 200 from healthz and
the frontend development server returned HTTP 200. Native startup had no stale
step. The existing window badge permission warning and Vite file-watcher/config
warnings remain; no full native interaction suite was run.
