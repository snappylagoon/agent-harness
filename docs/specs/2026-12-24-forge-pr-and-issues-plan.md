Status: Built (2026-12-24), steps f0 to f8: the provider interfaces and registry, the `gh` admission class (forge budget, priority, abort and process-tree kill), the cache, the watcher (`git.pr.watch`, `git.pr.unwatch`, `forge.pr_changed`), the stack bar, read-only GitHub issues (`git.issues.list`, `get`, `comments`), the Issues view, Start session from an issue and the `issue:` reference pill. GitHub through the `gh` CLI is the only provider. How it works is in [FORGES.md](../FORGES.md). Not built: comment on or close an issue, a REST transport, GitLab, Linear and Jira adapters, a tracker setting screen in the app, and a host publisher for `forge.issues_changed` (the type and the app invalidation exist). Load run: see reports/2026-12-24-forge-load.md. Extends Phase 3 of the [unified right sidebar git panel plan](2026-12-21-unified-right-sidebar-git-panel-plan.md) (the PR tab, built).

# Forge PRs, CI, comments and issues: plan

## 1. Purpose

The PR tab shows one PR with its CI checks and comment threads. This plan adds three things:

1. **Issues**: browse, search and open issues; start a session from an issue.
2. **Stack bar**: `Stack #N, i of n` on the PR header.
3. **Async layer**: many open tabs, projects and refreshes must not slow the host. Reads are batched, cached, shared, limited and pushed. No client polls on its own.

It also fixes the **provider interfaces**, so a second provider is a new adapter and not a rewrite.

## 2. What was studied

| Topic | Orca (`references/orca`) | T3 Code (`references/t3code`) | agent-harness today |
|---|---|---|---|
| Transport | `gh` CLI only (`gh api graphql`), main process | REST and GraphQL over HTTP; `gh` only for credentials | `gh` CLI, `GhCliForgeAdapter` |
| Spawn limit | 4 slots, abortable (`github-operation-slots.ts`) | 4 `gh` processes, 8 API calls | none for `gh`; `GitScheduler` covers git only |
| Calls per PR refresh | 1 batched GraphQL query (PR, checks, stack, merge state) | batched | up to 4 `gh` spawns (`pr view`, `pr checks`, comments GraphQL, `repo view`) |
| Cache | TTLs (stack 60 s, renderer 5 min), in-flight sharing, ETag, 512 entries / 16 MB | disk cache, 60 s TTL, shared reads, ETag | none |
| Rate limits | circuit breaker, budget gate for background refresh | quota guard, 10% reserve | none |
| Refresh | visible rows only, 10 s cooldown, reduced cadence when idle | server sweep every 1 min with backoff; WebSocket revision push; 5 min polling fallback | manual only |
| Stack | in the sidebar query, `GitHubPRStackMap` | not found | none |
| Issues | `listWorkItems`: query parser, page numbers, detail dialog, worktree `linkedIssue` | full route: paginated list, filters, saved views, detail panel, thread links; GitHub, GitLab, Linear, Jira | `linkedIssues` chips on the PR header only |

Decisions taken from this:

- Keep `gh` as the transport (Orca). It reuses the user's login and needs no token store. A REST or token transport is a later second `ForgeTransport` behind the same interface.
- Take T3 Code's push model: one host-side watcher, one event, clients invalidate. This also matches AGENTS.md (reuse `@agent-harness/event-bus`).
- Take Orca's admission control: one global limit for forge child processes, interactive work first.
- Take T3 Code's split of code forge and issue tracker: Linear and Jira are trackers only, not code hosts.

## 3. Provider interfaces (ready for GitLab, Linear, Jira)

Three layers. Only the first has a GitHub implementation today.

```
ForgeTransport        how bytes move (gh CLI now; REST or glab later)
  └─ ChangeRequestProvider   PR / MR: current, checks, comments, stack, create, merge, ...   (GitHub now; GitLab later)
  └─ IssueTracker            issues: list, get, comments, (later) comment, transition       (GitHub now; GitLab, Linear, Jira later)
ProviderRegistry      maps a project repo (remote host) or a project setting to a provider id
```

Rules:

- **Two capabilities, not one `Forge`.** A project binds a `ChangeRequestProvider` from its git remote and an `IssueTracker` from a project setting that defaults to the same provider. So GitHub code with a Jira tracker works without new types.
- **Neutral model, no GitHub words in the shared types.** Use `ProviderId` (extend `ForgeId` in `packages/core/src/Projects.ts`; add `Linear` and `Jira` as tracker ids), `ref: { provider, id, key }` (`key` is `#41`, `ENG-12`, `PROJ-7`) and `url`. Never expose a GraphQL node id outside the adapter.
- **Capabilities are declared.** Each provider reports `ProviderCapabilities` (`checks`, `reviewThreads`, `stack`, `resolveThread`, `issueSearch`, `issueComment`, `issueTransition`, `labels`, `milestones`). The UI hides what a provider lacks. Nothing in the UI tests for `provider === github`.
- **Query model is small and shared.** `IssueQuery { text?, state?, assignee?, labels?, author?, sort?, cursor?, limit }`. A provider maps it to its own search (GitHub search syntax, JQL, Linear filter). `IssueQuery.raw` is an escape hatch the adapter may refuse.
- **Pagination is a cursor**, opaque to the client (GitHub uses page numbers inside it). Counts are optional (`total?`).
- **Errors are shared**: `ForgeErrorCode` stays, plus `RateLimited` and `NotFound`. An unavailable provider is a value (`status: "unavailable"` with a reason), as `currentPr` does today.
- **Existing names stay.** `IPr`, `IPrCheck` and the `git.pr.*` methods are not renamed (a rename is churn with no behavior). New code uses `ChangeRequest` only in the interface name. A GitLab MR maps onto `IPr`.
- **Wire format.** Snake_case on the wire, camelCase in TypeScript, as in AGENTS.md. Wire enum values come from one shared constants file (`core`), not literals.
- **A fake second provider is the proof.** `FakeProvider` in the test helpers implements both interfaces with different ids and a reduced capability set. The conformance suite runs against GitHub (recorded `gh` output) and the fake. If the suite needs GitHub-only knowledge, the interface is wrong.

Sketch (final names are set in step f5):

```ts
interface ChangeRequestProvider {
  readonly id: ProviderId;
  readonly capabilities: ProviderCapabilities;
  current(repo: RepoRef, signal: AbortSignal): Promise<PrCurrent>;
  detail(repo: RepoRef, number: number, signal: AbortSignal): Promise<PrDetail>; // pr + checks + threads + stack in one read
  // writes: create, updateBranch, merge, postComment, resolveThread (unchanged)
}
interface IssueTracker {
  readonly id: ProviderId;
  readonly capabilities: ProviderCapabilities;
  list(source: TrackerSource, query: IssueQuery, signal: AbortSignal): Promise<IssuePage>;
  get(source: TrackerSource, ref: IssueRef, signal: AbortSignal): Promise<IssueDetail>;
  comments(source: TrackerSource, ref: IssueRef, cursor: string | undefined, signal: AbortSignal): Promise<CommentPage>;
}
```

## 4. Async design

### 4.1 Admission: forge children are limited like git children

`GitScheduler` already has classes, budgets, priority, aging, a queue cap and `GitQueueFull`. Add a class `Forge` (budget 4, plus the existing 1 interactive reserve).

| Request | Priority |
|---|---|
| The visible PR tab or Issues view opens or refreshes by the user | Interactive |
| A reply to a click (merge, comment, resolve) | Interactive; a write is never dropped by the queue cap |
| Watcher refresh of a visible PR | Normal |
| Watcher refresh of a hidden PR, prefetch | Background (dropped when the queue is full) |

Every call takes an `AbortSignal`. On abort or timeout the child process tree is killed (today only a timeout kills the direct child). A client that leaves the tab aborts its queued Interactive read.

### 4.2 One read per surface

`detail` runs one `gh api graphql` query: PR fields, `statusCheckRollup`, review threads, issue comments, the stack and the merge state. Today's four spawns become one. Pagination inside the query (threads over 100) uses extra calls only when `hasNextPage` is true.

`currentPr` for the header and the `#N` pill stays a small query (`pr view` fields only) so the Changes tab does not pay for comments.

### 4.3 Cache, sharing, conditional reads

One in-memory cache in the host, bounded (entries and bytes), key `provider|host|owner/repo|kind|id`:

- **Stale-while-revalidate.** A read returns the cached value with `fetchedAt` and `stale: boolean` at once; if stale or forced, it starts one refresh and the client gets the update by event.
- **In-flight sharing.** Equal keys share one promise. A forced read supersedes an older one; a late older answer never overwrites a newer one (generation counter).
- **TTL.** Detail 30 s; issue list 60 s; issue detail 60 s; closed or merged items 15 min. Failure is cached 5 s so a broken `gh` is not hammered.
- **ETag.** REST-shaped reads (`gh api --include` with `If-None-Match`) revalidate for free on 304. GraphQL reads cannot use ETag, so GraphQL cost is controlled by TTL and the watcher cadence.
- **Rate-limit gate.** Read `rateLimit { remaining resetAt }` from each GraphQL answer. Below 10% remaining, Background and Normal refresh stop until `resetAt`; Interactive still runs. A repeated `AuthRequired` opens a breaker for 60 s.
- **Writes invalidate** the keys of the item (and the list) and publish the event.

### 4.4 Watcher and push

One `ForgeWatcher` in the host (not per client):

- A **watch** is `(provider, repo, pr number)` held by a client subscription (the tab is visible). Last client gone: the watch stops after 30 s.
- **Cadence** per watch: 15 s while any check is `queued` or `in_progress`; 60 s while the PR is open and checks are done; 15 min for merged or closed; stop when the window is hidden for 6 min. Failures back off 2x up to 15 min. Window focus triggers one read if data is older than the cadence.
- Reads run as Normal priority through 4.1, bounded to 3 at once, with jitter so many watches do not align.
- **Change detection**: a hash of the normalized value. Only a real change publishes.
- **Event**: `EventType.ForgePrChanged` and `EventType.ForgeIssuesChanged` (new constants in `@agent-harness/event-bus`; payload `{ repo, provider, number?, revision }`). The app uses the established UI invalidation path to refetch. No second emitter and no per-component subscription. Duplicate and out-of-order events are safe because the payload carries `revision` and the client ignores a lower one.
- Persisted writes publish through the transactional bus path. The watcher itself has no persisted state, so it uses the in-process publish.

### 4.5 Client state

The PR tab state (`PrTabState.ts`) is one discriminated union, with transitions in one reducer:

| State | Event | Next |
|---|---|---|
| `Idle` | `Open` | `Loading` |
| `Loading` | `Loaded(value)` | `Ready` |
| `Loading` | `Failed(e)` / `Unavailable(r)` | `Error` / `Unavailable` |
| `Ready` | `Refresh` / `Invalidated` | `Refreshing` (keeps the value) |
| `Refreshing` | `Loaded` | `Ready` |
| `Refreshing` | `Failed` | `Ready` with `staleSince` and an error line |
| any | `Close` | `Idle` (abort in flight, drop the watch) |
| any | `Loaded` with `revision` lower than held | ignored (stale event) |

Writes show pending edits at once and roll back on failure. The same union shape serves the Issues view.

## 5. Issues feature

### 5.1 Surface

A project-level **Issues** view (a right sidebar tab next to Git, and a full-width route for reading). Parts:

- **List**: title, key, state, labels, assignee, comment count, updated. Search box and filters (state, assignee, label, author, sort). Cursor pagination with `Next` and `Previous`. Counts when the provider gives them.
- **Detail pane**: body (markdown), labels, assignees, linked PRs, comments (All | Humans | Bots, the same component as the PR tab), `Open on provider`, `Copy link`.
- **Actions**: `Start session from issue` (creates a session draft in the project with the issue title, body and link as context; a worktree and branch name suggested from the key); `Reference in chat` (adds an `issue:` reference pill, using the existing `[Label](scheme:target)` pill path). The PR header chips for `linkedIssues` open this detail pane.
- **Scope (assumed, to confirm):** read-only plus the two actions. Commenting, editing and closing issues are not in this plan; the interface has `capabilities.issueComment` and `issueTransition` so they can be added.

### 5.2 Protocol

`git.issues.list`, `git.issues.get`, `git.issues.comments` (reads, `projects:read`). Each takes `repo`, plus the tracker source. A `tracker` project setting selects the provider and its source (`github` and `owner/repo` by default from the remote; a fork's `upstream` is selectable, as Orca does). Wire: snake_case. Client SDK: `client.git.issues.*`. Conformance cases and a demo backend, as for `git.pr.*`.

### 5.3 GitHub implementation

`gh api graphql` with a `search(type: ISSUE, query: $q, first: $n, after: $cursor)` query for the list, so one spawn returns a page and the counts (`issueCount`). Detail and comments by GraphQL on the issue node. `IssueQuery` is rendered into GitHub search text by one pure function with a table-driven test.

## 6. Steps (each is a vertical slice: protocol, host, app, tests, docs)

| Step | Slice | Done when |
|---|---|---|
| f0 | `Forge` class in `GitScheduler`; `AbortSignal` and process-tree kill in `defaultGhRunner`; `gh` calls go through it; counter for forge queue depth | A test floods 50 reads: at most 4 children at once; Interactive jumps the queue; abort kills the child |
| f1 | Batched `detail` query and `PrDetail`; `currentPr` slimmed; parse tests from recorded output | One spawn per tab refresh (counted in a test); same fields as today |
| f2 | Cache: SWR, in-flight sharing, generation, TTLs, rate-limit gate, breaker | Table tests for hit, stale, forced, failure, superseded read |
| f3 | `ForgeWatcher`, the two event types, client invalidation, `PrTabState` reducer table | Cadence and backoff tests with an injected clock; a stale event is ignored |
| f4 | Stack in the query and the stack bar in `PrHeader` | Demo backend shows `Stack #1788, 2 of 4`; collapsed list opens each PR |
| f5 | Provider interfaces, `ProviderRegistry`, `ProviderCapabilities`, `ForgeTransport`; `GhCliForgeAdapter` becomes the GitHub provider; `FakeProvider` and the conformance suite | Suite passes for both; UI reads capabilities only |
| f6 | `IssueTracker` for GitHub; `git.issues.*` protocol, host, SDK, conformance, demo | List, filter, page and get work against recorded output |
| f7 | Issues view in the app (list, filters, pagination, detail, comments filter) | Geometry follows the chrome tokens in AGENTS.md; verified in the running app |
| f8 | `Start session from issue`, `issue:` reference pill, PR chip links | The draft carries title, body and link; the pill survives a reload |
| f9 | Docs: a page for forges in `docs/`, index rows; a load report in `docs/specs/reports/` | `bun run docs:check` passes; the report shows host loop lag and queue depth with N watched PRs |

Order: f0, f1, f2 first (they remove the load risk), then f3, f5, f6, f4, f7, f8, f9. f5 comes before f6 so the issue tracker is written against the final interface. During development run scoped tests of the files touched; at the end run `bun run golden` and `bun run test:guards`.

## 7. Verification of "does not block the host"

- **Unit:** the scheduler, cache and watcher with an injected clock and a fake runner. No test spawns a real `gh`.
- **Count test:** a refresh of one PR tab starts exactly one forge child (f1).
- **Load run:** the stress harness ([STRESS.md](../STRESS.md)) with 20 watched PRs on a fake `gh` that sleeps 1.5 s: report `loop_lag_max_ms`, forge queue depth, child count and event count, and compare with a run with no watches. Acceptance: no new lag above the baseline budget in the host scale report.
- **Stale rule:** any forge step in these runs that makes no progress for 2 minutes is reported as `STALE: <step>`.

## 8. Risks and open questions

- `gh api graphql` returns no ETag. If GraphQL cost proves high, the first change is a longer TTL for done checks, and the second is a REST transport.
- `gh` on Windows needs the reconstructed user environment (`UserEnv.ts`); the scheduler change must keep passing it.
- GitHub Enterprise hosts work through `--hostname`; the registry keys on host so two hosts do not share a cache entry.
- Answered: the issue scope is read-only browsing plus Start session and the `issue:` pill (no commenting or closing). A project may bind a tracker that is not its code host through `update({ tracker })`; the setting UI is not built.
- Evidence gate: no model-facing text changes in this plan. If an agent tool for issues is added later, it needs a benchmark report first.
