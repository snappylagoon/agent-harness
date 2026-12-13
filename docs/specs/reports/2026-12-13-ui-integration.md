Status: UI branches reviewed and integrated; provider work and merge to main pending.

# Shared theme, shell rail and hierarchy integration

## Reviewed inputs

| Branch | Reviewed head |
| --- | --- |
| shared-shadcn-tokens | b477a2f6272b5f85fea3bc56eeef2734f982e838 |
| shell-navigation-rail | 93967cf8fbc4d87d92d33d301b148de37e82add3 |
| projects-subagent-tree | 34737a90bd0455afc712e26c9a265ad11ba74752 |

## Reconciliation

- The rail retains Home, New session, Chats, Projects, Notifications and Settings, independent of the content sidebar.
- Chats and Projects share one scrolling session list; the bottom Agents pane, split handle and exclusive filters remain removed.
- The Projects selection test checks the retained project selector rather than the removed Agents pane.
- Sidebar navigation tests locate controls in the rail; hierarchy tests retain parent/child navigation and disclosure coverage.
- Documentation describes rail navigation, the inbox footer location and the single-list hierarchy together.
- The original theme values, runtime selection and shared token stylesheet remain intact.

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

The first combined UI selection had 86 passes and one failure: a rail assertion
expected the removed Agents region after selecting Projects. It was changed to
check project-selector visibility, and the same combined selection then passed.
Existing React act and production bundle-size warnings remain.

## Limits

- Worker browser evidence covers exact rail dimensions, expansion, tooltip suppression, mobile sheet behavior and curved branches in light/dark; the coordinator's combined verification above is automated UI/build verification.
- Worker reports identify unrelated baseline Settings/Webhooks expectations, header turn_in_flight fixture behavior and the broader Keymap storage guard; this integration does not claim a green full suite.
- The rail worker restarted its isolated Vite fixture after its stale watchdog fired; final worker cleanup removed the fixture. The coordinator's checks had no stale step.
- Native desktop restart and live provider verification remain pending the provider worker and final merge.
