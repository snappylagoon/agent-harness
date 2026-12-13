Status: implemented and verified on combined branch; coordinator documentation/review complete, final correction verified; native activation pending.

# Workspace routing, session tabs and project Tasks

## 1. Problem Summary

- Scope: desktop navigation, route-assigned workspace components, scoped tab sets, project issues and cross-feature events.
- Decisions: React; existing hash transport and route registry; no new routing/state framework; existing EventBus; one navigation owner.
- Decisions: Chats means existing unbound-chat scope; Projects opens a real project list; selecting a project opens its own workspace.
- Decisions: project Tasks uses all existing local project issues; movable but nonclosable; no Tasks in Chats or delegate chat controls.
- Constraints: preserve 40px chrome/32px controls, circle-family icons, desktop surfaces, settings/plugin routes and existing tablet/mobile presentation.
- Questions: None blocking; no external forge issue feed, mobile redesign or backend issue API expansion.

## 2. Current Flow Graph

```mermaid
flowchart TD
  Rail[Rail / project selector] --> Segment[Persisted segment + project stores]
  Segment --> List[Sidebar list filter]
  Click[Session link] --> Shortcut[Current-scope dock shortcut + fallback store]
  Click --> Hash[Hash route]
  Hash --> Root[Async root/project resolution]
  Shortcut --> Replace[focus-or-replace / Tasks same-session early return]
  Root --> Host[PaneHost scope / route / focus effects]
  Replace --> Host
  Host --> Layout[Scoped LayoutStore / Dockview]
  Layout --> Hash
  Host --> Tasks[Orchestrator/delegate session Tasks]
  Board[/board] --> Project[Remembered project issue board]
```

| Evidence at d42c8c3 | Finding |
| --- | --- |
| `src/features/layout/useDockKeys.ts:153`, `Layout.ts:272`, `PaneHost.tsx:396` | Tasks mistaken for chat; missing session replaces tab; wrong scope mutates before resolution |
| `src/layout/ShellNavigation.tsx:48`, `features/sidebar/CurrentProject.ts:8`, `ScopeFollow.ts:24` | Segment/project state can disagree with URL and dock |
| `src/features/layout/PaneHost.tsx:181`, `DockPlusMenu.tsx:125`, `screens/chat/ChatWorkspace.tsx:30` | Session-owned Tasks in dock and fallback |
| `src/features/board/Board.ts:39`, `screens/board/BoardScreen.tsx:14` | Existing project-scoped issues API and board |
| `packages/event-bus/src/MemoryBus.ts:45`, `src/features/events/useBusInvalidation.ts:143` | Reusable local bus and central host-stream bridge |
| `packages/storage/src/orm/mikro/repositories/Projects.ts:11` | Project/membership writes lack lifecycle events |

- App source prefix in evidence: `apps/agent-harness-app/`.
- Investigations: ignored reports in sibling `inspect-project-task-tabs`, `inspect-session-tab-navigation`, `inspect-workspace-routing` worktrees.

## 3. Expected Behaviour & Flow Graph

```mermaid
flowchart TD
  Intent[Cross-feature command / location observed] --> Nav[One typed navigation state machine]
  Nav --> Resolve[Resolve project / session root; latest request wins]
  Resolve -->|R5 missing / failure| Recovery[Recoverable state / retry; no wrong-scope write]
  Resolve -->|R1 R2 accepted| Route[Canonical route + assigned outlet]
  Route --> Sidebar[Derived rail / list / project identity]
  Route --> Scope[Explicit Chats or project layout scope]
  Scope --> Policy[R3 R6 migrate Tasks / retain other tabs]
  Policy --> Select[R2 open or activate exact chat / selected pane]
  Select --> Adapter[Dock or fallback renderer]
  Adapter -->|User intent only| Nav
  Host[Transactional host facts] --> Bridge[R4 central invalidation]
  Bridge --> Resolve
```

| ID | Rule | Observable outcome |
| --- | --- | --- |
| R1 | URL owns workspace composition | Rail/project navigation changes URL, assigned components, list and independent scoped tab set together |
| R2 | Resolve scope before open-or-activate | Every session click activates its own chat or appends a tab; no replacement, duplicate or wrong-scope write; repeated same-URL click works |
| R3 | Tasks belongs to a validated project | Zero Tasks in Chats; exactly one project Tasks, including no open sessions; cannot close through UI/key/model/library/group operations |
| R4 | Typed cross-feature bus requests and committed host facts | One app-local existing MemoryBus; no persisted/replayed clicks; project/delete/rebind facts refresh current route/data through existing bridge |
| R5 | Latest intent and explicit failure states | Delayed A cannot override B; missing and failed differ; retry works; no editable board before validation |
| R6 | Compatible persistence and history | v1 layouts and non-Tasks panes survive; explicit links beat resume hints; Back/forward/reload select correctly; drafts survive |
| R7 | Preserve existing UI contracts | 40/32 geometry, controls, settings/plugin/auxiliary navigation and deferred-width presentation remain functional |

| Address | Assigned outlet / selection |
| --- | --- |
| `/chats` | Chats sidebar + global workspace; restore valid visible selection or empty state |
| `/chats/new` | Scoped new-session screen |
| `/chats/sessions/:sessionId` | Global workspace; resolve and activate chat |
| `/projects` | Project list sidebar + real project list; no previous project's dock |
| `/projects/:projectId` | Validated project sidebar + workspace; restore selection, Tasks default when empty |
| `/projects/:projectId/new` | New session bound to validated project |
| `/projects/:projectId/sessions/:sessionId` | Validate membership; correct mismatched URL by replace |
| Scope base + `?pane=<paneId>` | Existing non-chat pane selection; invalid pane uses deterministic fallback |
| `/sessions/:id`, `/sessions`, `/board` | Compatibility aliases; resolve membership/project once; replace to canonical route |
| `/sessions/all`, settings/query, auxiliary, `/x/...` | Preserve existing route registry and plugin boundary |

| Phase / event | Transition / invariant |
| --- | --- |
| Any / new command or location | Resolving with new request identity; obsolete previous request |
| Resolving / matching result | Ready; apply only validated scope and selection |
| Any / older response or dock acknowledgement | Ignore; no echo intent or route overwrite |
| Resolving / missing or transport error | Missing or Failed; preserve valid documents; retry creates new request |
| Ready / same target | Reapply focus without duplicate tab/history |
| Ready / user pane focus or focused-pane close | Owner derives selection and history policy; adapter projection never dispatches another command |
| Ready / refreshed membership or deletion | Revalidate current route only; correction via replace, no historical click replay |
| Any / teardown | Abort resolution and subscriptions; no late application |

## 4. Key Changes

| Owner | Files / boundary | Rule / proof |
| --- | --- | --- |
| A: route + activation vertical slice | `router/*`, `routes.tsx`, `features/navigation/*`, `App`, `Shell*`, sidebar scope/entry producers, session links/pickers/palette/inbox, `PaneHost`, `useDockKeys`, `Layout`, `LayoutStore`, `LastPlace`, dock adapter/rendering, fallback tabs, settings/plugin route extraction | R1/R2/R5/R6/R7; route/transition tables, real session-click integration and desktop browser history/focus/draft checks |
| B: project Tasks policy + content | New `features/layout/ProjectTasksIdentity.ts`, `ProjectTasks.ts`; project BoardView wrapper and focused policy/content tests; no edits to A-owned existing layout/router files | R3/R6; pinned policy, idempotent legacy Tasks migration, project issue CRUD/list scope |
| C: event contract + committed project facts | `packages/event-bus/src/Types.ts`, project event payload contracts, storage Projects repository, existing central `useBusInvalidation`, event/storage/bridge tests | R4; transactional commit/rollback, membership/delete invalidation, gap/replay/cleanup |
| Coordinator integration/review | Plan/report index, `docs/APP.md`, integration report; merge B/C into A after review; final combined verification | R1–R7; tested combined source, local main merge and desktop restart; no push |

### Frozen integration boundaries

- A owns all existing layout/router files; B supplies helpers, not parallel writes to `Layout` or `PaneHost`.
- B exports `projectTasksPaneId(projectId)` using `tasks:project:<id>`; `isProjectTasksPane(doc, paneId)` is identity-only, type-imports Layout and has no runtime Layout dependency.
- B exports `reconcileProjectTasks(doc): LayoutDoc`; remove legacy session Tasks, preserve other refs/groups/active where valid, ensure one canonical project Tasks, none in global. Runtime Layout helpers may be imported here; Layout must not import this reconciliation module.
- B exports `ProjectTasksView({projectId})`; project issue scope only, independent of session/orchestrator. Route owner validates project before mounting.
- A wires identity guard into model close; reconciliation into load/save/library/shape ingress; project render/count into PaneHost; removes old Tasks creation/menu/fallback policies and obsolete tests.
- A adds named open-or-activate mode; tab identity is not the eight-live-render budget; keep explicit replace/split semantics separate.
- C adds shared `EventType.UiWorkspaceNavigationRequested`, `ProjectCreated`, `ProjectUpdated`, `ProjectDeleted`, `SessionProjectChanged`; values follow existing dotted convention (`ui.workspace_navigation_requested`, `project.created`, `project.updated`, `project.deleted`, `session.project_changed`).
- A owns validated local command payload types/adapter; C owns project fact payloads. Wire payload fields snake_case; app records camelCase; no second emitter or server round trip for clicks.
- Existing global/project persistence keys remain; no version bump that discards v1 docs. Legacy reads are migration hints; route is current navigation authority.
- Settings/plugin contexts consume resolved route session identity; remove obsolete session-path regexes without changing plugin capability contracts.

## 5. Implementation Steps

- [ ] Commit this plan and index before worker implementation; base all workers on its commit.
- [ ] A: implement typed route/build/history and navigation reducer/adapter; publish exact API ownership early.
- [ ] B, parallel: implement tested project Tasks identity/reconciliation/content helpers; report commit for A integration.
- [ ] C, parallel: implement shared event constants and transactional project/membership facts; report early contract commit and completed verification.
- [ ] Coordinator: review B/C results; send exact verified heads to A for integration; no uncontrolled cross-worktree edits.
- [ ] A: remove competing segment/project selection, fallback and PaneHost navigation writers; complete all route/entrypoint/renderer wiring.
- [ ] R6: retain unresolved old refs; correct confirmed wrong-scope refs conservatively; destination persistence before source removal; never delete sessions/drafts or clear storage wholesale.
- [ ] Verify focused route/history/transition, open-or-activate, pinned-close/migration, project issue, bus/invalidation and rollback cases; delete obsolete session Tasks scenarios/fixtures.
- [ ] Verify actual desktop: two projects + unbound chat, independent tab sets, same-route click, overflow/other group/maximized focus, draft continuity, real project-only issues, close paths, slow A then B, missing/error recovery.
- [ ] Verify dock-disabled fallback against the same route/tab policy; no session Tasks or fixed Orchestrator title.
- [ ] Verify root/app affected typechecks, production build, guards, docs, diff; existing verbose per-test output with bounded logged progress. One full Bun suite at a time; full suite not required for this slice.
- [ ] Verify existing 40/32 and 48/36 override geometry, no added toggles; tablet/mobile presentation preservation only.
- [ ] Coordinator: update actual docs and plan completion status, review combined diff, merge locally into main, rebuild resources and restart desktop; verify window and backend/frontend health.
- Limitations: no native full-suite claim without execution; unrelated baseline failures require exact-base evidence; no live provider calls needed; retain worktrees and do not push.
