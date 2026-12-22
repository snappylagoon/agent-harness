# Unified Right Sidebar Git Panel: Plan & Specification

Status: Proposed. Phase 3 (pull requests, CI checks and comments: the PR tab, the PR pill and dot, the AI Fix and Address handoff into the chat draft) is implemented; later phases are not built. Written 2026-12-21, hardened after feasibility audit 2026-12-22 against `agent-harness` at `152af15e`.

## Goal

Consolidate the three separate Git-related buttons in the desktop right sidebar header (`Workspaces`, `Git branches`, `Git history`) into **one** built-in top-level icon tab:

- **Tab ID:** `builtin:git`
- **Tooltip / accessible label:** `"Git branches & workspaces"`
- **Icon:** `GitBranchIcon`

The right sidebar top header becomes:
`[ Files ]  [ Git branches & workspaces ]  [ Child sessions (when a session is focused) ]  [ ...plugin entries ]`

Inside the unified Git panel, expose **three compact sub-tabs**:

1. **`Changes`** — Working-tree source control (branch picker popover with full branch inventory & switching, sync/ahead-behind bar, commit composer with AI commit-message generation, staged & unstaged working-tree changes with search/view-mode/stage/unstage/discard/diff, and a collapsible **`History`** commit timeline at the bottom).
2. **`PR`** — Pull request overview and review hub for the active branch (header with PR `#number`/status/linked issues, merge/update-branch split control, failing-CI callout with **`Fix`** AI handoff, collapsible CI checks list, and threaded comments with `All | Humans | Bots` filter, review-status grouping, and AI resolve/summarize actions).
3. **`Worktrees`** — Project-wide managed workspaces (`New workspace`, repo status chips, session counts, worktree folder links, `Remove`), read-only `Other worktrees` discovered by Git, and collapsible `Workspace history` lineage.

## Why 3 Sub-Tabs Instead of 4

- **Branches** lives in the top branch switcher popover (`<branch> ⌄`) inside `Changes`: searchable list of all local branches across the active repo(s), showing checkout location (worktree name, `Project checkout`, or `Not checked out`), one-click branch switch, create branch, and open folder. This preserves every capability of `ProjectBranchInventory` while making branch switching immediately accessible.
- **History** lives as a collapsible `HISTORY` section beneath `CHANGES` inside `Changes` (collapsed by default so working-tree changes get full height). Deep links from the left sidebar (`showGitHistory` on a session row's branch chip) open `builtin:git` → `Changes`, auto-expand `HISTORY`, and scroll it into view.
- **`PR`** and **`Worktrees`** keep dedicated sub-tabs because `PR` is a dense current-branch review/CI workspace and `Worktrees` is a project-wide multi-checkout management surface.

## Grounding Against Existing Codebase

### Already implemented

| Area | Location | Current capability |
|---|---|---|
| Right sidebar shell & state | `apps/agent-harness-app/src/features/surfaces/RightSidebar.tsx`, `RightSidebarState.ts`, `RightSidebarTabs.tsx` | Built-in icon tabs (`builtin:files`, `builtin:workspaces`, `builtin:branches`, `builtin:child-sessions`, `builtin:git-history`), persisted in plugin state `app` / `sidebar-right`, `showGitHistory(target)` helper |
| Workspaces / worktrees UI | `apps/agent-harness-app/src/features/workspaces/WorkspacesTab.tsx`, `CreateWorkspaceDialog.tsx`, `RemoveWorkspaceDialog.tsx`, `WorkspacesState.ts`, `WorkspaceRows.ts` | Managed workspaces, external worktrees, workspace lineage, create/remove dialogs |
| Local branches UI & hooks | `apps/agent-harness-app/src/features/workspaces/ProjectBranchInventory.tsx`, `ProjectCheckouts.ts`, `features/chat/useGitBranches.ts`, `client/GitBranches.ts` | `sessions.branches.{list,switch}` and `projects.branches.{list,switch}` wired; branch table shows checkout path and open folder |
| Commit history UI | `apps/agent-harness-app/src/features/workspaces/GitHistory.tsx` | Renders latest 50 commits per repo from `sessions.branches.history` (requires `sessionId`) |
| Diff viewer & dock panes | `apps/agent-harness-app/src/features/changes/DiffView.tsx`, `CodeMirrorDiff.tsx`, `TurnDiffPane.tsx`, `BranchPane.tsx`, `features/layout/Layout.ts` | Lazy CodeMirror `MergeView` side-by-side diff (`DiffFile` with hunks & binary support), `PaneKind.File` dock tabs |
| Git host & protocol | `packages/protocol/src/methods/Branches.ts`, `packages/host/src/methods/Branches.ts`, `packages/plugin-projects/src/{GitAsync.ts,KeyedLock.ts,BranchDiff.ts,Remotes.ts}` | `sessions.branches.{list,switch,history}`, `projects.branches.{list,switch}`, `runGitAsync`, `KeyedLock`, `parseNumstat`, `parseNameStatus`, `parseRemoteUrl` & `forgeOf` (`Github`, `Gitlab`, `Bitbucket`) |
| Event bus invalidation | `packages/event-bus/src/Types.ts`, `apps/agent-harness-app/src/features/events/invalidation/projects.ts` | `ProjectBranchSwitched`, `SessionBranchSwitched`, `TaskFolderCreated/Changed/Removed` |
| Built-in operation prompts | `packages/core/src/operations/{Names.ts,Prompts.ts}`, `packages/plugin-prompts/src/Defaults.ts` | Authored prompt registry for titles, summaries, memory, etc. |
| Demo world | `apps/agent-harness-app/src/demo/{Backend.ts,GitBranches.ts,Context.ts}` | Stateful in-memory SDK fake validated against protocol schemas (`tests/app/Demo.test.ts`) |

### Gaps to build

1. **Unified right sidebar shell & state migration** (`builtin:git` + persisted `gitTab` + collapsible `History` target handling).
2. **Project-level commit history** (`projects.branches.history`) so `History` works with or without a focused session.
3. **Working-tree source control backend & UI** (status with staged/unstaged/untracked + line stats, stage, unstage, discard, commit, working-tree file diff, branch create, upstream ahead/behind & fetch/pull/push, AI commit-message generation).
4. **Pull request backend & UI** (forge-agnostic protocol methods backed initially by a local `gh` CLI `ForgeAdapter`: active-branch PR detection, PR creation, PR detail, CI checks + log/url links, review/issue comments + posting + resolving, update-branch/merge actions, and AI fix/resolve handoff into chat).
5. **Demo backend & tests** covering every new protocol method and UI state machine.

---

## Feasibility Audit & Runtime Hardening Rules

These five runtime, API-surface, and guardrail constraints are mandatory across Phases 1–3:

### 1. Managed-Desktop Wiped Environment (`managed_engine.rs`) & Non-Interactive Subprocesses
- The Tauri desktop supervisor (`apps/agent-harness-app/src-tauri/src/managed_engine.rs`) spawns the sidecar with `env_clear()` and injects only `SystemRoot` and `AGENT_HARNESS_*` variables (`PATH`, `USERPROFILE`, `HOME`, `APPDATA`, and `LOCALAPPDATA` are absent).
- Add a shared non-secret user OS environment helper in `packages/plugin-projects` (mirroring the Windows registry `HKLM\...\Environment` + `HKCU\Environment` + `GetUserProfileDirectoryW` / `USERPROFILE` reconstruction pattern in `packages/agent/src/tools/WindowsEnvironment.ts` and `Shell.ts` without crossing package boundaries, and stripping `AGENT_HARNESS_*` / credential env vars).
- Pass this reconstructed user environment—plus `GIT_TERMINAL_PROMPT=0`, `GCM_INTERACTIVE=never`, and `GH_PROMPT_DISABLED=1`—to:
  - Every `GhCliForgeAdapter` subprocess (`gh` needs `APPDATA` / `USERPROFILE` / `HOME` / `XDG_CONFIG_HOME` to read `gh/hosts.yml` and OS keyring tokens).
  - Config-reading or networked `git` subprocesses (`commit`, `fetch`, `pull`, `push`) so user `~/.gitconfig` (`user.name`, `user.email`, `credential.helper`, SSH `HOME`) resolves cleanly in the packaged desktop app without hanging on interactive stdin prompts.
- Resolve the `gh` binary explicitly when `PATH` lookup misses: check reconstructed `PATH`, `%ProgramFiles%\GitHub CLI\gh.exe`, `%LOCALAPPDATA%\Programs\GitHub CLI\gh.exe`, `/opt/homebrew/bin/gh`, and `/usr/local/bin/gh`.

### 2. Global `GIT_CONCURRENCY = 3` Semaphore (`GitAsync.ts`) & Active-Turn Guard
- `runGitAsync` uses a process-wide semaphore of 3 concurrent `git` processes with a 20s timeout (`packages/plugin-projects/src/GitAsync.ts`).
- Keep `git.status` strictly bounded to **at most 2 git subprocesses per repo**:
  1. `git status --porcelain=v2 -z --branch --untracked-files=all`
  2. Only when dirty files exist: `git diff HEAD --numstat -z` (or staged + unstaged `--numstat -z` on unborn `HEAD`), computing untracked line counts in TypeScript only for small text files (`<= 256 KiB`) rather than spawning per-file git processes.
  3. Cache or piggyback `mergeBase` (`behindBase`) onto the branch/status read without per-file subprocesses.
- **Active-turn mutation guard:** Every mutating working-tree method (`git.stage`, `git.unstage`, `git.discard`, `git.commit`, `git.sync`, and `git.branches.create` when `checkout !== false`) must check whether an agent turn is currently running in any session bound to that checkout path (matching `branchesSwitch` in `packages/host/src/methods/Branches.ts`) and refuse with a clear `ConflictError` (`turn_in_progress`) so UI mutations cannot corrupt in-flight agent edits or turn checkpoints.

### 3. Unified Target Union for Phase 2 & Phase 3 Protocol Methods
- Keep `projects.branches.history` symmetrical with `sessions.branches.history` in Phase 1.
- For Phase 2 (`git.*`) and Phase 3 (`git.pr.*`), **do not duplicate endpoints across `sessions.*` and `projects.*`**. Expose a single top-level `git.*` namespace accepting a discriminated target union:
  ```ts
  export type GitTarget =
    | { readonly session_id: Id }
    | { readonly project_id: Id; readonly workspace?: string };
  ```
- Scope enforcement: register `git.*` read methods under `projects:read` (with host target authorization checking the caller's session/project access) and write methods under `projects:write`, validating `repo` against the resolved session or project checkout folders (`samePath`). This cuts the new protocol surface from ~35 endpoints down to **18 total** (`projects.branches.history` + 9 `git.*` + 8 `git.pr.*`) across `packages/protocol`, `Scopes.ts`, `Bindings.ts`, `openapi.json`, `Mirror.generated.ts`, conformance cases, and demo handlers.

### 4. Guardrail Ratchets (`bun run test:guards`) & Operation Prompt Aspect
Every file added or modified must pass all guard tests cleanly without adding entries to `tests/guards/ratchet-exceptions.json`:
- **`StateMachineGuards.test.ts`:**
  - Model async/dialog/action flows as explicit `as const` discriminated unions in owning pure `*State.ts` reducer modules (like `GitBranchChipState.ts`, `WorkspacesState.ts`, `ViewerState.ts`) using optional `?:` properties on union variants rather than multiple `| null` fields alongside `status`/`phase`.
  - Never combine paired lifecycle booleans (`isLoading` + `isError`, etc.) or 3+ nullable `useState<... | null>(null)` hooks in one component.
  - Every statement-level `switch` on a union/enum must include an exhaustive `default: return assertNever(x)` (or handle every variant with `default` throwing/calling `assertNever`).
- **`SharedUiControls.test.ts`:**
  - Use `@/components/ui/*` primitives (`Button`, `Input`, `Textarea`, `Popover`, `DropdownMenu`, `Select`, `Tabs`, `Badge`, `Tooltip`, `Dialog`, `AlertDialog`, `ScrollArea`) and native `<details><summary>` where appropriate; never raw unstyled `<button>`, `<input>`, `<select>`, or `<textarea>`. Never edit generated files under `apps/agent-harness-app/src/components/ui/`.
- **`QueryShape.test.ts`:**
  - Keep `.map()`, `.filter()`, and `.reduce()` out of TanStack Query `queryFn` callbacks; `queryFn` must only call the SDK client and return wire data (transform in `select:` or `useMemo`).
- **`PublicSurface.test.ts` & browser bundle guard:**
  - `apps/agent-harness-app` imports only public package entrypoints (`@agent-harness/client-sdk`, `@agent-harness/protocol`, `@agent-harness/i18n`, etc.)—never deep relative or unexported subpath imports, and never Node/Bun-only runtime modules from browser code.
- **`EventCoverage.test.ts` & `EventVisibility.test.ts`:**
  - Every new `EventType` (such as `EventType.GitWorkingTreeChanged = "git.working_tree_changed"`) must be wired in `packages/host/src/methods/Events.ts` (visibility filter), `apps/agent-harness-app/src/features/events/invalidation/` (targeted query keys, never `keys.sessions.all`), `docs/EVENT_BUS.md`, `tests/host/EventVisibility.test.ts`, and `tests/app/BusRefresh.test.ts`.
- **Operation prompt registration (`packages/core/src/operations/Names.ts`):**
  - Register the Phase 2 AI commit-message operation under the existing `summaries` aspect as `aspect: "summaries", operation: "commit"` (`id: "summaries.commit"`, `promptId: "op_summaries_commit"`, `endpoints: [Chat]`, `options: TurnSummaryOptionsSchema`, `enabled: true`, `inherits: true`) with an authored `COMMIT_SUMMARY_PROMPT` (`name: "op_summaries_commit"`) in `packages/core/src/operations/Prompts.ts`. Do **not** add a new `ASPECT_ID`, which would ripple across storage/settings aspect tables and UI tabs.

### 5. Dock Diff Serialization (`Layout.ts` & `PaneHost.tsx`) & External Change Refresh
- `apps/agent-harness-app/src/features/layout/Layout.ts` strips unknown `PaneRef` fields during layout persistence (`sanitizePaneRef` / `textFields`). Any new optional `PaneRef` fields for working-tree diffs (`gitRepo`, `gitDiffScope`, `workspace`) must be added to `PaneRef`, whitelisted in `Layout.ts` serialization/validation, and branched cleanly in `PaneHost.tsx` (`PaneKind.File` → `GitDiffPane` when `gitDiffScope` is set, before falling back to `TurnDiffPane` / `FilePane`).
- Reuse `parsePatch` from `packages/host/src/methods/TurnCheckpoints.ts` (extracted to a shared helper or `packages/plugin-projects`) so `git.diff` emits the exact `DiffFile` shape consumed by `DiffView.tsx`.
- Enable `refetchOnWindowFocus: true` on the active `git.status` query (in addition to `useBusInvalidation` on `git.working_tree_changed` / `turn_changes.recorded` and the manual `Refresh` button) so external terminal/editor git operations reflect immediately when returning to the app window, without background polling timers.

---

## Architecture & State Model

### 1. Right Sidebar State (`RightSidebarState.ts`)

Replace separate top-level Git tab IDs with a single top-level tab and an inner sub-tab:

```ts
export const GIT_TAB = "builtin:git";
export const GitSubTab = { Changes: "changes", Pr: "pr", Worktrees: "worktrees" } as const;
export type GitSubTab = (typeof GitSubTab)[keyof typeof GitSubTab];
```

- `RightSidebarSnapshot` gains:
  - `gitTab: GitSubTab` (persisted alongside `open`, `width`, `tab` in `app` / `sidebar-right`, default `GitSubTab.Changes`).
  - `gitHistoryExpanded: boolean` (session-only UI signal; `showGitHistory(target)` opens the sidebar, selects `tab: GIT_TAB`, `gitTab: GitSubTab.Changes`, sets `gitHistory: target`, and expands/scrolls `HISTORY`).
- **Persisted state migration on `load()`:**
  - `"builtin:workspaces"` → `tab: GIT_TAB`, `gitTab: GitSubTab.Worktrees`
  - `"builtin:branches"` → `tab: GIT_TAB`, `gitTab: GitSubTab.Changes`
  - `"builtin:git-history"` → `tab: GIT_TAB`, `gitTab: GitSubTab.Changes` (`gitHistoryExpanded: true`)
- **Deep-link helpers:**
  - `setRightSidebarGitTab(gitTab: GitSubTab)`
  - `showGitPanel(gitTab?: GitSubTab)` (opens sidebar + switches to `GIT_TAB` + `gitTab`)
  - `showGitHistory(target: GitHistoryTarget)` (preserves existing signature used by `SessionList.tsx`)
  - `setGitHistoryExpanded(expanded: boolean)`

### 2. Multi-Repo Targeting

A project or session can link multiple Git repositories (`ProjectDetail.repos` / `Host.sessionGitFolders`).

- When a session is focused, the default checkout target is the **focused session's checkout** (`{ session_id }`, resolving its task folder worktree if bound to one, else the project root repo(s)).
- When no session is focused, the target is `{ project_id }` (with optional `workspace` if viewing a specific workspace).
- When the active target has multiple repos (`repos.length > 1`), a compact repo selector appears in the `Changes` / `PR` header. Single-repo projects show no extra repo chrome.
- `Worktrees` is always project-scoped (`projectId`).

### 3. Component Layout (`apps/agent-harness-app/src/features/git/`)

Create a dedicated `features/git/` module (sharing/importing from `features/workspaces/` and `features/changes/` without cross-screen imports):

- `GitPanel.tsx` — Outer container inside `RightSidebar` with the 3-tab segmented header (`Changes`, `PR`, `Worktrees`), live count badge on `Changes`, status dot on `PR`, and `role="tabpanel"` per sub-tab.
- `GitPanelState.ts` — Pure discriminated-union reducer(s) for view filter (`All changes` / `Staged` / `Unstaged` / `Untracked`), search query, list vs. tree view mode, expanded folders, discard/merge confirmation dialog state, and commit submission / AI generation state.
- `BranchSwitcher.tsx` — `<branch> ⌄` popover button replacing `ProjectBranchInventory` as a standalone tab:
  - Search input filtering local branches
  - Rows showing branch name, current checkmark, checkout location badge (`Project checkout`, workspace name, external path, or `Not checked out`), switch action (reusing `useGitBranches` / guard messaging), and `Open folder` button
  - Inline `Create branch…` row at bottom (Phase 2)
- `ChangesTab.tsx` — Phase 1 shell + Phase 2 full working-tree source control:
  - Top branch bar: `BranchSwitcher`, primary `Create PR` (or `#1562` pill jumping to `PR` tab when a PR exists), sync/ahead-behind/merge-base status line + `Refresh` button
  - Commit composer card: `Message` textarea, sparkle AI generate icon button, split primary action (`+ Stage All` when nothing is staged and changes exist; `Commit` when staged changes exist; dropdown with `Commit & Push`, `Amend last commit`, `Stage All & Commit`)
  - Changes toolbar: filter dropdown (`All changes ⌄`) + total count badge, search toggle/input, list/tree view toggle, overflow menu (`Stage all`, `Unstage all`, `Discard all`, `Fetch`, `Pull`, `Push`)
  - Collapsible `STAGED <n>` section (visible when staged > 0) with Unstage all (`-`) and per-file unstage/diff actions
  - Collapsible `CHANGES <n>` section with Discard all (`↩`), Stage all (`+`), View all diff, and file rows (file type icon, filename + muted relative directory, `+added -removed`, single-letter status badge `M` / `U` / `A` / `D` / `R`, hover/focus discard & stage buttons, click to open diff in a dock tab)
  - Collapsible `HISTORY` section at the bottom rendering `GitHistory` (session-scoped when a session or `gitHistory` target is active, project-scoped via `projects.branches.history` otherwise)
- `GitDiffPane.tsx` — Read-only working-tree `DiffView` pane rendered in the main dock for `PaneKind.File` when `gitDiffScope` is set on `PaneRef`.
- `PrTab.tsx` & `PrTabState.ts` — Phase 1 empty/placeholder state; Phase 3 full PR review & CI panel:
  - Empty state when no PR exists for the current branch: branch summary + `Create PR` form (title, base branch, body, draft toggle) or `gh` setup guidance when `gh` is missing/unauthenticated
  - PR Header: PR icon, `#<number>`, status badge (`OPEN`, `DRAFT`, `MERGED`, `CLOSED`), `Refresh`, overflow menu (`Open on GitHub`, `Copy URL`, `Copy branch name`), PR title + linked issue chips (`#41`, `#37`), last updated relative timestamp
  - Merge / branch bar: split primary button reflecting real state (`Behind` / `Update branch`, `Merge PR`, `Squash and merge`, `Rebase and merge`, or disabled state with reason when blocked/conflicts/merged)
  - Failing checks banner (when `failing > 0`): red/amber callout (`"<n> failing checks — Inspect details or start an AI fix pass"`) + **`Fix`** button (sends structured failing-check context into the active chat or opens a new project chat)
  - Collapsible `Checks` section: summary counts (`32 passing · 2 failing · 1 pending`), scrollable check list (status icon, name, duration, relative time, open-in-browser icon)
  - `COMMENTS <n>` section: header with AI summarize/address icon, `+` new comment composer, segmented filter (`All <n> | Humans <n> | Bots <n>`), grouped sections (`NEEDS REVIEW · <n>`, `CONVERSATION`, `RESOLVED`), each comment showing avatar/handle, relative time, `BOT` badge when applicable, clickable `file:line` badge (opens file in dock when local), safe `Markdown` body (no raw HTML), reactions, nested replies, and `Reply` / `Resolve` / `Address with AI` actions.
- `Worktrees` sub-tab — Reuses existing `apps/agent-harness-app/src/features/workspaces/WorkspacesTab.tsx` directly inside `GitPanel`.

### 4. Opening Working-Tree Diffs in the Dock

Clicking a changed file in `Changes` opens a read-only CodeMirror side-by-side diff (`DiffView`) in the main dock, reusing `PaneKind.File` (similar to `TurnDiffPane`):
- Extend `PaneRef` in `features/layout/Layout.ts` with optional `gitRepo?: string`, `gitDiffScope?: "staged" | "unstaged" | "all"`, and `workspace?: string` (whitelisted in `Layout.ts` text fields and handled in `PaneHost.tsx`).
- Add `openGitDiff(scope, { target, repo, path, diffScope })` whose pane id is `git-diff:<targetKey>:<repo>:<diffScope>:<path>` (or `:all` when `path` is omitted for "View all diff"), focusing an existing tab on repeat click.

---

## Protocol, Host & Backend Contracts

All git commands in `packages/plugin-projects` run through `runGitAsync` with `--literal-pathspecs`, `-c core.quotePath=false`, bounded timeouts, non-interactive env (`GIT_TERMINAL_PROMPT=0`), and per-repo serialization via `KeyedLock`. Every method validates that `repo` matches one of the authorized session/project git folders (`samePath`).

### Phase 1 Protocol Additions (1 method)

| Method | REST | Scope | Purpose |
|---|---|---|---|
| `projects.branches.history` | `GET /projects/{project_id}/branches/history` | `projects:read` | Latest 50 commits reachable from `HEAD` per project repo (optional `workspace` query param, matching `projects.branches.list`). Same `BranchHistory` shape as `sessions.branches.history`. |

### Phase 2 Protocol Additions — Unified `git.*` Namespace (9 methods)

All Phase 2 methods take `target: GitTarget` (`{ session_id: Id } | { project_id: Id, workspace?: string }`), delegating to `packages/host/src/methods/Git.ts` and pure git helpers in `packages/plugin-projects/src/WorkingTree.ts`.

| Method | REST | Scope | Params (`target` + ...) | Result / Behavior |
|---|---|---|---|---|
| `git.status` | `POST /git/status` | `projects:read` | `repo?: string` | Per repo (`<= 2` git calls/repo): `path`, `branch`, `detached`, `upstream` (`name`, `ahead`, `behind`), `mergeBase` (`ref`, `behindBase`), `state` (`clean \| dirty \| merging \| rebasing \| cherry_picking`), `files: [{ path, oldPath?, stagedStatus, unstagedStatus, added, removed, binary }]` (capped at `500` files with `truncated` & `omitted`) |
| `git.diff` | `POST /git/diff` | `projects:read` | `repo`, `path?`, `scope: "unstaged" \| "staged" \| "all"` | Parsed `DiffFile[]` (unified hunks + binary flag, capped at `1 MiB` per file, matching `DiffView`'s `DiffFile` contract; untracked files rendered as all-added hunks) |
| `git.stage` | `POST /git/stage` | `projects:write` | `repo`, `paths?: string[]` | Active-turn guard; runs `git add -- <paths>` or `git add -A`; returns updated repo status; emits `git.working_tree_changed` |
| `git.unstage` | `POST /git/unstage` | `projects:write` | `repo`, `paths?: string[]` | Active-turn guard; runs `git restore --staged -- <paths>` (or `git rm --cached -r -- <paths>` on unborn `HEAD`); returns updated repo status; emits `git.working_tree_changed` |
| `git.discard` | `POST /git/discard` | `projects:write` | `repo`, `paths?: string[]`, `include_untracked?: boolean` | Active-turn guard; runs `git restore --worktree -- <paths>` for tracked files and removes explicit untracked files inside `repo` (never `git clean -fdx`; refuses paths outside `repo`); emits `git.working_tree_changed` |
| `git.commit` | `POST /git/commit` | `projects:write` | `repo`, `message`, `amend?: boolean`, `stage_all?: boolean` | Active-turn guard; reconstructed user env; optionally stages all, runs `git commit -m <msg>` (refuses empty message or empty index with `nothing_to_commit`); returns `{ sha, subject, status }`; emits `git.working_tree_changed` |
| `git.sync` | `POST /git/sync` | `projects:write` | `repo`, `action: "fetch" \| "pull" \| "push"`, `set_upstream?: boolean` | Active-turn guard (for `pull`); reconstructed user env + `GIT_TERMINAL_PROMPT=0`; runs `git fetch --prune`, `git pull --ff-only`, or `git push` (`-u origin HEAD` when `set_upstream`); returns updated repo status; emits `git.working_tree_changed` |
| `git.branches.create` | `POST /git/branches/create` | `projects:write` | `repo`, `name`, `base?: string`, `checkout?: boolean` | Validates `git check-ref-format --branch`, creates local branch (and switches if `checkout !== false` under existing dirty/active-turn guards); emits `project.branch_switched` / `session.branch_switched` |
| `git.commit_message` | `POST /git/commit-message` | `projects:write` | `repo`, `scope?: "staged" \| "all"` | Generates a concise commit message from the repo's diff (truncated to `32 KiB` budget) using built-in operation `summaries.commit` (`op_summaries_commit`), falling back cleanly with a typed error if no model provider is configured |

**Event bus addition:**
- `EventType.GitWorkingTreeChanged` (`"git.working_tree_changed"`) — payload `{ projectId?: Id, sessionId?: Id, workspace?: string, repo: string }`; emitted on stage/unstage/discard/commit/sync; registered in `Events.ts` visibility and mapped in `apps/agent-harness-app/src/features/events/invalidation/projects.ts` to invalidate `keys.git.status`, `keys.git.diff`, `keys.projects.branchHistory`, and `keys.sessions.branchHistory`.
- Additionally, `turn_changes.recorded` invalidates `keys.git.status` and `keys.git.diff` so agent edits immediately update the `Changes` badge and file list without polling.

### Phase 3 Protocol Additions — Unified `git.pr.*` Namespace (8 methods)

Forge detection reuses `readRemotes` / `parseRemoteUrl` / `forgeOf` in `packages/plugin-projects/src/Remotes.ts`.

Define a narrow `ForgeAdapter` interface in `packages/plugin-projects/src/ForgeAdapter.ts` with a `GhCliForgeAdapter` implementation in `packages/plugin-projects/src/GhCliForgeAdapter.ts` invoking the locally authenticated `gh` CLI with reconstructed user OS env (`GH_PROMPT_DISABLED=1`), explicit binary resolution, strict timeouts, and argument arrays (never shell interpolation).

| Method | REST | Scope | Params (`target` + `repo` + ...) | Result / Behavior |
|---|---|---|---|---|
| `git.pr.current` | `POST /git/pr/current` | `projects:read` | `repo` | `{ status: "ok", pr }` \| `{ status: "none", branch, defaultBranch, remote }` \| `{ status: "unavailable", reason: "no_remote" \| "unsupported_forge" \| "cli_missing" \| "auth_required", detail }`. `pr` includes: `number`, `title`, `url`, `state` (`OPEN \| DRAFT \| MERGED \| CLOSED`), `author`, `headRef`, `baseRef`, `updatedAt`, `linkedIssues: [{ number, url }]`, `mergeable` (`MERGEABLE \| CONFLICTING \| UNKNOWN`), `mergeStateStatus` (`BEHIND \| BLOCKED \| CLEAN \| DIRTY \| UNSTABLE \| DRAFT`), `reviewDecision`, `counts` (`passing`, `failing`, `pending`, `unresolvedThreads`, `totalComments`, `humanComments`, `botComments`). |
| `git.pr.checks` | `POST /git/pr/checks` | `projects:read` | `repo`, `pr_number` | `checks: [{ id, name, status, conclusion, durationMs?, completedAt?, detailsUrl?, appName? }]` |
| `git.pr.comments` | `POST /git/pr/comments` | `projects:read` | `repo`, `pr_number` | `threads: [{ id, kind: "review" \| "issue", isResolved, isOutdated, path?, line?, comments: [{ id, author, avatarUrl?, isBot, body, createdAt, updatedAt, url?, reactions: [{ content, count }] }] }]` |
| `git.pr.create` | `POST /git/pr/create` | `projects:write` | `repo`, `title`, `body`, `base?`, `draft?: boolean` | Pushes branch if needed (`GIT_TERMINAL_PROMPT=0`) and opens PR via `gh pr create`; returns `pr` |
| `git.pr.update_branch` | `POST /git/pr/update-branch` | `projects:write` | `repo`, `pr_number` | Updates PR branch from base (`gh pr update-branch`) |
| `git.pr.merge` | `POST /git/pr/merge` | `projects:write` | `repo`, `pr_number`, `method: "merge" \| "squash" \| "rebase"`, `delete_branch?: boolean` | Merges PR (`gh pr merge`); emits `git.working_tree_changed` |
| `git.pr.comment` | `POST /git/pr/comment` | `projects:write` | `repo`, `pr_number`, `body`, `reply_to_thread_id?` | Posts a new PR comment or review-thread reply |
| `git.pr.resolve_thread` | `POST /git/pr/resolve-thread` | `projects:write` | `repo`, `pr_number`, `thread_id`, `resolved: boolean` | Resolves or unresolves a review thread via GraphQL mutation |

**AI Handoff Actions (`Fix` / `Address with AI`):**
- Clicking **`Fix`** on the failing checks banner (or **`Address`** on a review thread / header AI button) formats a concise, grounded prompt (PR `#number`, failing check names + URLs or review comment file/line/body) and populates/starts a turn in the focused session's composer (or opens a new project session draft when none is focused), using the existing chat composer draft / navigation path.

---

## Phased Delivery Plan

### Phase 1 — Unified Right Sidebar Git Shell (`builtin:git` + 3 Sub-Tabs)
**Scope:**
1. Protocol, Host, API binding, Client SDK, Conformance cases, and Demo backend: add `projects.branches.history` (reusing `branchesHistory` in `packages/host/src/methods/Branches.ts`), regenerate `openapi.json` and `Mirror.generated.ts`.
2. `RightSidebarState.ts` & `RightSidebar.tsx`:
   - Replace `builtin:workspaces`, `builtin:branches`, and `builtin:git-history` with a single `builtin:git` tab (`GitBranchIcon`, label/tooltip `"Git branches & workspaces"`). Remove dead `ProjectBranchInventory` top-level tab wiring if superseded by `BranchSwitcher`.
   - Add persisted `gitTab` (`changes | pr | worktrees`) and migrate legacy saved tab IDs seamlessly.
   - Update `showGitHistory` to open `builtin:git` → `Changes`, auto-expand `HISTORY`, and pass the target.
3. New `features/git/` components:
   - `GitPanel.tsx` with the 3-tab strip (`Changes`, `PR`, `Worktrees`) obeying `--chrome-height` / `--chrome-control-height` geometry tokens.
   - `BranchSwitcher.tsx` popover in `Changes` header: lists all local branches with search, checkout location, `Open folder`, and one-click branch switch (`useGitBranches`).
   - `ChangesTab.tsx`: top branch bar (`BranchSwitcher` + `Create PR` button jumping to `PR` tab + `Refresh`), clean shell ready for Phase 2 working-tree controls, and collapsible **`HISTORY`** section wrapping `GitHistory` (supporting both `sessionId` and `projectId`).
   - `PrTab.tsx`: clean Phase-3 placeholder showing detected repo/branch context.
   - `Worktrees` sub-tab rendering existing `WorkspacesTab`.
4. Tests & Docs:
   - Unit tests for `RightSidebarState` migration & `showGitHistory` transitions.
   - Update `tests/app/WorkspacesTabUi.tsx`, `tests/app/RightSidebarTabs.test.tsx`, `tests/app/SidebarUi.tsx`, and `tests/app/Demo.test.ts` (schema validation for `projects.branches.history`).
   - Update `docs/APP.md`, `docs/BRANCHES.md`, and `docs/specs/PROTOCOL_CATALOGUE.md`.

### Phase 2 — Working-Tree Source Control (Image #2)
**Scope:**
1. `packages/plugin-projects/src/UserEnv.ts` (non-secret OS environment reconstruction for wiped sidecar env) and `packages/plugin-projects/src/WorkingTree.ts`: pure async git helpers (`<= 2` git calls/repo for status, unified working-tree diff reusing `parsePatch`, stage, unstage, safe discard, commit, sync `fetch`/`pull`/`push`, and branch creation, all `KeyedLock`-serialized).
2. Unified `git.*` Protocol (`packages/protocol/src/methods/Git.ts`), Host (`packages/host/src/methods/Git.ts` with active-turn mutation guard), API bindings, Client SDK (`client.git.*`), `EventType.GitWorkingTreeChanged` (wired across `Events.ts`, bus invalidation, `docs/EVENT_BUS.md`), Conformance cases, and Demo backend (`apps/agent-harness-app/src/demo/Git.ts`).
3. Built-in `summaries.commit` (`op_summaries_commit`) operation prompt in `packages/core/src/operations/{Names.ts,Prompts.ts}` and host `git.commit_message` handler.
4. Full `ChangesTab.tsx`, `GitPanelState.ts`, & `GitDiffPane.tsx` UI:
   - Ahead/behind & merge-base status line + sync actions + `refetchOnWindowFocus: true`
   - Inline `Create branch…` inside `BranchSwitcher.tsx`
   - Commit composer with AI generate sparkle button and split `+ Stage All` / `Commit` button + dropdown (`Commit & Push`, `Amend last commit`, `Stage All & Commit`)
   - `All changes ⌄` filter + count badge, search bar, list/tree view toggle, overflow menu
   - Collapsible `STAGED` and `CHANGES` sections with discard confirmation (`AlertDialog`), per-file stage/unstage/discard, line stats, status letter (`M`/`U`/`A`/`D`/`R`), and click-to-open dock diff (`GitDiffPane` via `Layout.ts` & `PaneHost.tsx`).
   - Live count badge on the `Changes` sub-tab, updated via bus invalidation (`git.working_tree_changed` & `turn_changes.recorded`).
5. Tests & Docs: pure reducer tests (`GitPanelState.test.ts`), `WorkingTree.test.ts` (real temporary git repos), host/API tests, `BusRefresh.test.ts`, `EventVisibility.test.ts`, UI + axe-core tests, demo schema validation, and `docs/APP.md` / `docs/BRANCHES.md` / `docs/EVENT_BUS.md` / `docs/specs/PROTOCOL_CATALOGUE.md`.

### Phase 3 — Pull Requests, CI Checks & Comments (Image #3)
**Scope:**
1. `packages/plugin-projects/src/ForgeAdapter.ts` + `GhCliForgeAdapter.ts` (explicit `gh` path discovery, reconstructed user OS env with `GH_PROMPT_DISABLED=1`, injectable command runner for deterministic unit tests, strict timeouts, safe argument arrays).
2. Unified `git.pr.*` Protocol (`packages/protocol/src/methods/PullRequests.ts`), Host (`packages/host/src/methods/PullRequests.ts`), API bindings, Client SDK (`client.git.pr.*`), Conformance cases, and Demo backend (`apps/agent-harness-app/src/demo/PullRequests.ts` with realistic demo PR, checks, human + bot review threads).
3. Full `PrTab.tsx` & `PrTabState.ts` UI:
   - Header (`#<num>`, state pill, refresh, overflow, title, linked issues, relative time) and `#<num>` PR pill in `ChangesTab` header when a PR is open
   - Split branch/merge action bar (`Behind` / `Update branch` / `Merge PR` dropdown with merge confirmation)
   - Failing checks alert + **`Fix`** AI handoff button into active/draft chat composer
   - Collapsible `Checks` list with status icons, durations, external links, and status dot badge on the `PR` sub-tab
   - `COMMENTS` section with `All | Humans | Bots` filter, review-status grouping (`NEEDS REVIEW`, `CONVERSATION`, `RESOLVED`), `BOT` badges, clickable `file:line` badges opening files in dock, safe `Markdown` rendering, reactions, reply composer, resolve toggle, and AI address/summarize actions
   - `Create PR` view when the active branch has no PR yet, and clear setup guidance when `gh` is absent or unauthenticated.
4. Tests & Docs: `GhCliForgeAdapter.test.ts` fixture tests, host/protocol tests, `PrTabState.test.ts`, `PrTab` UI + axe-core tests, demo schema validation, `docs/APP.md` & `docs/specs/PROTOCOL_CATALOGUE.md` updates, and spec status update.

---

## Verification & Quality Gates

- During subtask development, run only scoped tests for touched files plus targeted package typechecks.
- For step/final verification, run the repository golden runner (`bun run golden --tier=fast` and `bun run golden --tier=app` / `bun run app:build`), `bun run typecheck`, `bun run test:guards`, and `bun run docs:check` (following `AGENTS.md`: background logs, timeouts, never concurrent full runs).

## Conventions & Guardrails

- **UI primitives:** Only `src/components/ui` (shadcn on Base UI, using `render={...}`, never `asChild`) and Tailwind utility classes / theme tokens (`--chrome-height`, `--chrome-control-height`); never edit generated files in `components/ui/`.
- **Untrusted text:** Commit subjects, branch names, PR titles, and PR comment bodies must render as plain text or through the app's `Markdown` component (never raw HTML).
- **Safety:** Destructive Git actions (`discard`, `merge`, `amend`) always require explicit user confirmation and never run silently or bypass worktree/dirty/active-turn guards.
- **No polling timers:** Keep queries event-driven via `useBusInvalidation` + `refetchOnWindowFocus: true` + explicit manual refresh buttons.
