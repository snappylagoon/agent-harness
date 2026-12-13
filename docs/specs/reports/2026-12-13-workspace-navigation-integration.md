Status: reviewed, merged into main and activated locally.

# Route-owned workspaces integration

Plan: [workspace navigation](../2026-12-13-workspace-navigation-plan.md). Base main: `d42c8c3`. Reviewed implementation head: `6d19818d34313af7e5388ca92ec6c47fe7141b5a`, including Tasks `a58e42d`, events `acd7865` and SDK test correction `086b82c`.

## Built behavior

- Hash routes assign Chats, project list, project workspace and new/session components. Project identity/list/tab scope derives from the accepted route; old segment and session-tab selection stores are removed.
- One typed navigation lifecycle resolves scope before opening or activating the exact chat pane. Normal navigation appends absent sessions, preserves other tabs, and reapplies same-address selection without duplicate history. Split/replace remain explicit actions; the render budget does not remove tab identities.
- Chats has zero Tasks. Each validated project has one movable, nonclosable Tasks pane, independent of sessions, using all real project issues. Model and library/load/save reconciliation enforce this in dock and fallback.
- Existing MemoryBus carries validated, live-only app navigation commands. Transactional host project/membership facts refresh current data through the central bridge; replay does not repeat clicks.
- Compatible v1 persistence preserves other refs/groups. Confirmed misplaced sessions are removed from source only after destination durability confirmation; unresolved/error refs remain recoverable. Explicit URLs override resume hints.

## Coordinator review

Reviewed route parsing/building, lifecycle and command owner, workspace/provider composition, pure open-or-activate, Tasks migration/identity and issue rendering, model/library close paths, conservative layout relocation, central invalidation, committed-log transaction isolation and host webhook ownership. Inspected the actual 1280px multi-group desktop screenshot. No dependency, model/provider, prompt, evidence-gate or AGENTS change.

The final source review caught a corrupted fallback tab-close glyph; A corrected it with an explicit JSX Unicode escape in `1ae786459311326f9fd13174316c90cf2f2cf207`. All 11 real sidebar/fallback UI cases and full app typecheck passed after correction. The coordinator integrated that exact head. Documentation now describes the new flow and removes obsolete source/test references; final coordinator docs check passes (58 files) and whitespace review passes.

## Verification evidence

| Slice | Proven checks |
| --- | --- |
| Tasks helper/content B | 20 policy tests, two demo project issue scope/create tests, app/test types, 44 guards |
| Events/storage/host C | 86 focused, 86 regression and 33 host/webhook tests; root/storage/event-bus/host/app types; 44 guards |
| Combined navigation A | 192 focused model/route/command tests; 11 real sidebar cases including dock/fallback and modified clicks; 18 existing selector/board cases; 23 affected BusRefresh tests; full app source/scripts/tests and root types; production build; 44 guards |
| Actual Orca browser | Two project issue scopes, Chats without Tasks, separate tab sets, repeated click/history, cross-group/maximized exit, ten-tab overflow visibility, pinned Tasks keyboard close/no close affordance, scoped first-message session creation, settings/plugin/back/reload, draft continuity |
| Geometry | Actual 1280/1137/1024 CSS viewports: rows 40px, controls 32px, override 48/36 and no page overflow |

Overlapping targeted reruns are not summed as distinct coverage. Detailed ignored evidence remains under each investigator worktree `.tmp`; A has nine screenshots and browser command/measurement records in `inspect-workspace-routing/.tmp`.

## Limits and command incidents

No full Bun suite, native PostgreSQL run or cold-restart draft persistence claim. PostgreSQL manager replacement is unit-tested. A broader direct guard run reproduced the unrelated Keymap storage guard failure on exact plan base; required `bun run test:guards` passes. C stopped one test-ordering stall at 68 seconds and corrected rejection/abort ordering; final reruns pass. A corrected an owned log-reader encoding error and stopped only its test child. No implementation command reached the 120-second no-growth watchdog. All task fixture servers/tabs were cleaned; main desktop remained untouched during implementation.

## Activation

Main fast-forwarded to `7ee32a4`, including the reviewed implementation and documentation. Frozen dependency synchronization, workspace preparation and the desktop sidecar/resources rebuild succeeded. Native development compilation completed in 56 seconds and the Agent Harness window opened (PID 30836). The checkout-owned backend `/healthz` on port 59392 and frontend port 1420 both returned HTTP 200. The startup watchdog was released after these checks; development processes intentionally remain running for testing. Existing badge-count permission and Vite config/file-watcher warnings remain. No coordinator command went stale. Nothing has been pushed and existing worktrees are retained.
