# Unified Right Sidebar Git Panel: Plan & Specification

Status: Proposed (written 2026-12-21 against `agent-harness` at `5c1b1720`).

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
| Local branches UI & hooks | `apps/agent-harness-app/src/features/workspaces/ProjectBranchInventory.tsx`, `ProjectCheckouts.tsx`, `features/chat/useGitBranches.ts`, `client/GitBranches.ts` | `sessions.branches.{list,switch}` and `projects.branches.{list,switch}` wired; branch table shows checkout path and open folder |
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
  - `showGitPanel(gitTab: GitSubTab)` (opens sidebar + switches to `GIT_TAB` + `gitTab`)
  - `showGitHistory(target: GitHistoryTarget)` (preserves existing signature used by `SessionList.tsx`)

### 2. Multi-Repo Targeting

A project or session can link multiple Git repositories (`ProjectDetail.repos` / `Host.sessionGitFolders`).

- When a session is focused, the default checkout target is the **focused session's checkout** (e.g., its task folder worktree if bound to one, else the project root repo(s)).
- When no session is focused (or the project has multiple repos), a compact repo selector appears in the `Changes` / `PR` header only when `repos.length > 1`. Single-repo projects show no extra repo chrome.
- `Worktrees` is always project-scoped (`projectId`).

### 3. Component Layout (`apps/agent-harness-app/src/features/git/`)

Create a dedicated `features/git/` module (sharing/importing from `features/workspaces/` and `features/changes/` without cross-screen imports):

- `GitPanel.tsx` — Outer container inside `RightSidebar` with the 3-tab segmented header (`Changes`, `PR`, `Worktrees`), live count badge on `Changes`, status dot on `PR`, and `role="tabpanel"` per sub-tab.
- `GitPanelState.ts` — Pure reducer(s) for view filter (`All changes` / `Staged` / `Unstaged` / `Untracked`), search query, list vs. tree view mode, expanded folders, and commit submission / AI generation state.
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
- `PrTab.tsx` — Phase 1 empty/placeholder state; Phase 3 full PR review & CI panel:
  - Empty state when no PR exists for the current branch: branch summary + `Create PR` form (title, base branch, body, draft toggle) or `gh` setup guidance when `gh` is missing/unauthenticated
  - PR Header: PR icon, `#<number>`, status badge (`OPEN`, `DRAFT`, `MERGED`, `CLOSED`), `Refresh`, overflow menu (`Open on GitHub`, `Copy URL`, `Copy branch name`, `Mark ready / Convert to draft`), PR title + linked issue chips (`#41`, `#37`), last updated relative timestamp
  - Merge / branch bar: split primary button reflecting real state (`Behind` / `Update branch`, `Merge PR`, `Squash and merge`, `Rebase and merge`, or disabled state with reason when blocked/conflicts/merged)
  - Failing checks banner (when `failing > 0`): red/amber callout (`"<n> failing checks — Inspect details or start an AI fix pass"`) + **`Fix`** button (sends structured failing-check context into the active chat or opens a new project chat)
  - Collapsible `Checks` section: summary counts (`32 passing · 2 failing · 1 pending`), scrollable check list (status icon, name, duration, relative time, open-in-browser icon, expandable failure excerpt/log snippet)
  - `COMMENTS <n>` section: header with AI summarize/address icon, filter button, `+` new comment composer, segmented filter (`All <n> | Humans <n> | Bots <n>`), grouped sections (`NEEDS REVIEW · <n>`, `CONVERSATION`, `RESOLVED`), each comment showing avatar/handle, relative time, `BOT` badge when applicable, clickable `file:line` badge (opens file in dock at line when local), safe `Markdown` body (no raw HTML), reactions, nested replies, and `Reply` / `Resolve` / `Address with AI` actions.
- `WorktreesTab.tsx` — Reuses existing `apps/agent-harness-app/src/features/workspaces/WorkspacesTab.tsx` directly inside the `Worktrees` sub-tab.

### 4. Opening Working-Tree Diffs in the Dock

Clicking a changed file in `Changes` opens a read-only CodeMirror side-by-side diff (`DiffView`) in the main dock, reusing `PaneKind.File` (similar to `TurnDiffPane`):
- Add a working-tree diff pane helper (e.g., `openGitDiff(target, repo, path, scope: "staged" | "unstaged" | "all")`) whose pane id is `git-diff:<targetKey>:<repo>:<scope>:<path>`, so reopening focuses the existing tab.
- "View all diff" opens a multi-file working-tree diff pane (or focuses the dock Changes pane) showing all changed files sequentially.

---

## Protocol, Host & Backend Contracts

All git commands in `packages/plugin-projects` run through `runGitAsync` with `--literal-pathspecs`, `-c core.quotePath=false`, bounded timeouts, and per-repo serialization via `KeyedLock`. Every mutating method validates that `repo` matches one of the authorized session/project git folders (`samePath`).

### Phase 1 Protocol Additions

| Method | REST | Scope | Purpose |
|---|---|---|---|
| `projects.branches.history` | `GET /projects/{project_id}/branches/history` | `projects:read` | Latest 50 commits reachable from `HEAD` per project repo (optional `workspace` param, matching `projects.branches.list`). Same `BranchHistory` shape as `sessions.branches.history`. |

### Phase 2 Protocol Additions (Working-Tree Source Control)

All methods accept either `{ session_id }` (under `sessions.git.*`, scopes `sessions:read` / `sessions:write`) or `{ project_id, workspace? }` (under `projects.git.*`, scopes `projects:read` / `projects:write`), delegating to shared host services in `packages/host/src/methods/Git.ts` and pure git helpers in `packages/plugin-projects/src/WorkingTree.ts`.

| Method | Kind | Params (common: target + `repo`) | Result / Behavior |
|---|---|---|---|
| `*.git.status` | Read | `repo?` (all repos if omitted) | Per repo: `path`, `branch`, `detached`, `upstream` (`name`, `ahead`, `behind`), `mergeBase` (`ref`, `behindBase`), `state` (`clean \| dirty \| merging \| rebasing \| cherry-picking`), `files: [{ path, oldPath?, stagedStatus, unstagedStatus, added, removed, binary }]` (capped at `500` files with `truncated` & `omitted`) |
| `*.git.diff` | Read | `repo`, `path?`, `scope: "unstaged" \| "staged" \| "all"` | Parsed `DiffFile[]` (unified hunks + binary flag, capped at `1 MiB` per file, matching `TurnDiffPane`'s `DiffFile` contract; untracked files rendered as all-added hunks) |
| `*.git.stage` | Write | `repo`, `paths?: string[]` (`all: true` when omitted) | Runs `git add -- <paths>` or `git add -A`; returns updated repo status; emits `git.working_tree_changed` |
| `*.git.unstage` | Write | `repo`, `paths?: string[]` | Runs `git restore --staged -- <paths>` (or `git rm --cached` on unborn HEAD); returns updated repo status |
| `*.git.discard` | Write | `repo`, `paths?: string[]`, `includeUntracked?: boolean` | Runs `git restore --worktree -- <paths>` for tracked files and removes explicit untracked paths (never `git clean -fdx`; refuses paths outside repo). UI confirms before discarding. |
| `*.git.commit` | Write | `repo`, `message`, `amend?: boolean`, `stageAll?: boolean` | Optionally stages all, runs `git commit -m <msg>` (refuses empty message or empty index with `nothing_to_commit`); returns `{ sha, subject, status }`; emits `git.working_tree_changed` |
| `*.git.sync` | Write | `repo`, `action: "fetch" \| "pull" \| "push"`, `setUpstream?: boolean` | Runs `git fetch --prune`, `git pull --ff-only`, or `git push` (`-u origin HEAD` when `setUpstream`); returns updated repo status |
| `*.branches.create` | Write | `repo`, `name`, `base?: string`, `checkout?: boolean` | Validates `git check-ref-format --branch`, creates local branch (and switches if `checkout !== false` under existing dirty/turn guards); emits `*.branch_switched` |
| `*.git.commit_message` | Action | `repo`, `scope?: "staged" \| "all"` | Generates a concise commit message from the repo's diff (truncated to token budget) using a new built-in operation prompt `commit_message` registered in `packages/core/src/operations/{Names.ts,Prompts.ts}` and `packages/plugin-prompts/src/Defaults.ts` (editable via `prompt_edit` / Settings → Prompts) |

**Event bus addition:**
- `EventType.GitWorkingTreeChanged` (`"git.working_tree_changed"`) — emitted on stage/unstage/discard/commit/sync; mapped in `apps/agent-harness-app/src/features/events/invalidation/projects.ts` to invalidate `keys.projects.gitStatus`, `keys.sessions.gitStatus`, and `gitHistory` queries (never broad `keys.sessions.all`).
- Additionally, `turn_changes.recorded` invalidates the session's `gitStatus` query so agent edits immediately update the `Changes` badge and file list without polling.

### Phase 3 Protocol Additions (Pull Requests, CI Checks & Comments)

Forge detection reuses `readRemotes` / `parseRemoteUrl` / `forgeOf` in `packages/plugin-projects/src/Remotes.ts`.

Define a narrow `ForgeAdapter` interface in `packages/plugin-projects/src/ForgeAdapter.ts` with a Phase 3 `GhCliForgeAdapter` implementation invoking the locally authenticated `gh` CLI (`gh pr view`, `gh pr create`, `gh pr checks`, `gh api graphql` for review threads + resolution + bot detection, `gh pr comment`, `gh pr merge`, `gh pr update-branch`). If `gh` is not installed or not authenticated, the adapter returns a typed `forge_unavailable` / `forge_auth_required` result so the UI renders actionable setup instructions instead of a generic error.

| Method | Kind | Params (target + `repo`) | Result / Behavior |
|---|---|---|---|
| `*.git.pr.current` | Read | `repo` | `{ status: "ok", pr }` \| `{ status: "none", branch, defaultBranch, remote }` \| `{ status: "unavailable", reason: "no_remote" \| "unsupported_forge" \| "cli_missing" \| "auth_required", detail }`. `pr` includes: `number`, `title`, `url`, `state` (`OPEN \| DRAFT \| MERGED \| CLOSED`), `author`, `headRef`, `baseRef`, `updatedAt`, `linkedIssues: [{ number, url }]`, `mergeable` (`MERGEABLE \| CONFLICTING \| UNKNOWN`), `mergeStateStatus` (`BEHIND \| BLOCKED \| CLEAN \| DIRTY \| UNSTABLE \| DRAFT`), `reviewDecision`, `counts` (`passing`, `failing`, `pending`, `unresolvedThreads`, `totalComments`, `humanComments`, `botComments`). |
| `*.git.pr.checks` | Read | `repo`, `prNumber` | `checks: [{ id, name, status, conclusion, durationMs, completedAt, detailsUrl, appName }]` |
| `*.git.pr.comments` | Read | `repo`, `prNumber` | `threads: [{ id, kind: "review" \| "issue", isResolved, isOutdated, path?, line?, comments: [{ id, author, avatarUrl?, isBot, body, createdAt, updatedAt, url, reactions: [{ content, count }] }] }]` |
| `*.git.pr.create` | Write | `repo`, `title`, `body`, `base?`, `draft?: boolean` | Pushes branch if needed and opens PR via `gh pr create`; returns `pr` |
| `*.git.pr.update_branch` | Write | `repo`, `prNumber` | Updates PR branch from base (`gh pr update-branch`) |
| `*.git.pr.merge` | Write | `repo`, `prNumber`, `method: "merge" \| "squash" \| "rebase"`, `deleteBranch?: boolean` | Merges PR (`gh pr merge`); invalidates PR, branches, and history |
| `*.git.pr.comment` | Write | `repo`, `prNumber`, `body`, `replyToThreadId?` | Posts a new PR comment or review-thread reply |
| `*.git.pr.resolve_thread` | Write | `repo`, `prNumber`, `threadId`, `resolved: boolean` | Resolves or unresolves a review thread via GraphQL mutation |

**AI Handoff Actions (`Fix` / `Address with AI`):**
- Clicking **`Fix`** on the failing checks banner (or **`Address`** on a review thread / header AI button) formats a concise, grounded prompt (PR `#number`, failing check names + URLs or review comment file/line/body) and populates/starts a turn in the focused session's composer (or creates a new project session when none is focused), using the existing chat composer / turn submission path.

---

## Phased Delivery Plan

### Phase 1 — Unified Right Sidebar Git Shell (`builtin:git` + 3 Sub-Tabs)
**Scope:**
1. Protocol, Host, API binding, Client SDK, and Demo backend: add `projects.branches.history` (reusing the `branchesHistory` git log reader in `packages/host/src/methods/Branches.ts`).
2. `RightSidebarState.ts` & `RightSidebar.tsx`:
   - Replace `builtin:workspaces`, `builtin:branches`, and `builtin:git-history` with a single `builtin:git` tab (`GitBranchIcon`, label/tooltip `"Git branches & workspaces"`).
   - Add persisted `gitTab` (`changes | pr | worktrees`) and migrate legacy saved tab IDs seamlessly.
   - Update `showGitHistory` to open `builtin:git` → `Changes`, auto-expand `HISTORY`, and pass the target.
3. New `features/git/` components:
   - `GitPanel.tsx` with the 3-tab strip (`Changes`, `PR`, `Worktrees`).
   - `BranchSwitcher.tsx` popover in `Changes` header: lists all local branches with search, checkout location, `Open folder`, and one-click branch switch (`useGitBranches`).
   - `ChangesTab.tsx`: top branch bar (`BranchSwitcher` + disabled/placeholder `Create PR` jumping to `PR` tab + `Refresh`), Phase-2 placeholder notice for working-tree staging/commits, and collapsible **`HISTORY`** section wrapping `GitHistory` (supporting both `sessionId` and `projectId`).
   - `PrTab.tsx`: clean Phase-3 placeholder showing detected repo/branch context.
   - `Worktrees` sub-tab rendering existing `WorkspacesTab`.
4. Tests & Docs:
   - Unit tests for `RightSidebarState` migration & `showGitHistory` transitions.
   - Update `tests/app/WorkspacesTabUi.tsx`, `tests/app/RightSidebarTabs.test.tsx`, `tests/app/SidebarUi.tsx`, and `tests/app/Demo.test.ts` (schema validation for `projects.branches.history`).
   - Update `docs/APP.md` and `docs/BRANCHES.md`.

### Phase 2 — Working-Tree Source Control (Image #2)
**Scope:**
1. `packages/plugin-projects/src/WorkingTree.ts`: pure async git helpers for status (`status --porcelain=v2 -z --branch` + `diff --numstat -z`), working-tree diff (staged, unstaged, untracked), stage, unstage, discard, commit, sync (`fetch`/`pull`/`push`), and branch creation (`KeyedLock`-serialized).
2. Protocol (`packages/protocol/src/methods/Git.ts`), Host (`packages/host/src/methods/Git.ts`), API bindings, Client SDK, `EventType.GitWorkingTreeChanged`, and Demo backend (`apps/agent-harness-app/src/demo/Git.ts`).
3. Built-in `commit_message` operation prompt (`packages/core/src/operations/`, `packages/plugin-prompts/`) and host handler.
4. Full `ChangesTab.tsx` UI:
   - Ahead/behind & merge-base status line + sync actions
   - Commit composer with AI generate sparkle button and split `+ Stage All` / `Commit` button + dropdown
   - `All changes ⌄` filter + count badge, search bar, list/tree view toggle, overflow menu
   - Collapsible `STAGED` and `CHANGES` sections with discard confirmation, per-file stage/unstage/discard, line stats, status letter (`M`/`U`/`A`/`D`/`R`), and click-to-open dock diff (`GitDiffPane` via `DiffView`).
   - Live count badge on the `Changes` sub-tab, updated via bus invalidation (`git.working_tree_changed` & `turn_changes.recorded`).
5. Tests: pure reducer tests (`GitPanelState.test.ts`), `WorkingTree.test.ts` (real temporary git repos), host/API tests, UI + axe-core tests, demo schema validation.

### Phase 3 — Pull Requests, CI Checks & Comments (Image #3)
**Scope:**
1. `packages/plugin-projects/src/ForgeAdapter.ts` + `GhCliForgeAdapter.ts` (injectable command runner for deterministic unit tests; strict timeouts and safe argument arrays—never shell interpolation).
2. Protocol (`packages/protocol/src/methods/PullRequests.ts`), Host (`packages/host/src/methods/PullRequests.ts`), API bindings, Client SDK, and Demo backend (`apps/agent-harness-app/src/demo/PullRequests.ts`).
3. Full `PrTab.tsx` UI:
   - Header (`#<num>`, state pill, refresh, overflow, title, linked issues, relative time)
   - Split branch/merge action bar (`Behind` / `Update branch` / `Merge PR` dropdown)
   - Failing checks alert + **`Fix`** AI handoff button
   - Collapsible `Checks` list with status icons, durations, external links, and status dot badge on the `PR` sub-tab
   - `COMMENTS` section with `All | Humans | Bots` filter, review-status grouping (`NEEDS REVIEW`, `CONVERSATION`, `RESOLVED`), `BOT` badges, clickable `file:line` badges opening files in dock, safe `Markdown` rendering, reactions, reply composer, resolve toggle, and AI resolve/summarize actions
   - `Create PR` view when the active branch has no PR yet, and clear setup guidance when `gh` is absent or unauthenticated.
4. Tests: `GhCliForgeAdapter` fixture tests, host/protocol tests, `PrTab` UI + axe-core tests, demo schema validation, and `docs/APP.md` updates.

---

## Verification & Quality Gates

At the end of every phase, verify from the repository root:

- `bun run typecheck`
- `bun run app:test` (including `tests/app/Demo.test.ts`, `tests/app/Ui.test.tsx`, `tests/app/AxeUi.tsx`, `tests/app/WorkspacesTab.test.tsx`, and new Git panel tests)
- `bun run test:guards` (ensuring `apps/agent-harness-app` imports only `@agent-harness/client-sdk` and shared tokens/UI primitives)
- `bun run app:build`
- Targeted package tests (`bun test tests/host/` / `bun test packages/plugin-projects/`) for any backend changes
- Visual inspection in demo mode (`bun run app:dev` → `http://localhost:1420/?demo`) at narrow (240px), default (320px), and wide (480px) right-sidebar widths in both light and dark themes.

## Conventions & Guardrails

- **UI primitives:** Only `src/components/ui` (shadcn on Base UI, using `render={...}`, never `asChild`) and Tailwind utility classes / theme tokens; never edit generated files in `components/ui/`.
- **Untrusted text:** Commit subjects, branch names, PR titles, and PR comment bodies must render as plain text or through the app's `Markdown` component (never raw HTML).
- **Safety:** Destructive Git actions (`discard`, `merge`, `amend`) always require explicit user confirmation and never run silently or bypass worktree/dirty guards.
- **No polling timers:** Keep queries event-driven via `useBusInvalidation` plus explicit manual refresh buttons (with bounded refetch-on-focus for PRs if desired).
