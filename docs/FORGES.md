# Forges: providers for pull requests and issues

This page describes the provider interfaces in `packages/plugin-projects/src`. A provider talks to one code host or issue tracker. GitHub through the `gh` CLI is the only provider built today. The types are provider-neutral, so GitLab, Linear and Jira can be added later.

The plan is in `docs/specs/2026-12-24-forge-pr-and-issues-plan.md`.

## Three layers

```
UI and host methods (git.pr.*)
        |   reads capabilities, never the provider name
        v
ProviderRegistry  ->  ChangeRequestProvider / IssueTracker
                              |   builds requests
                              v
                         ForgeTransport  ->  gh CLI, an HTTP client, or a fake
```

- **Transport** moves bytes. `ForgeTransport.run(request, signal)` takes a `TransportRequest` (`host`, `args`, `cwd`, `input`, `timeoutMs`) and returns a `TransportResponse` (`stdout`, `stderr`, `code`, `timedOut`). It rejects with the signal reason when the signal aborts.
- **Provider** builds requests and parses answers. `ChangeRequestProvider` covers pull or merge requests. `IssueTracker` covers read-only issue browsing. One provider may serve both.
- **Registry** finds the provider for a remote host or a project setting.

## Names

| Name | File | Meaning |
|---|---|---|
| `ProviderId` | `packages/core/src/Projects.ts` | Every provider: the `ForgeId` values plus `linear` and `jira`. `ForgeId` stays the project remote wire value. |
| `ProviderCapabilities` | `ProviderTypes.ts` | One boolean for each key in `PROVIDER_CAPABILITY_KEYS` (core): `checks`, `reviewThreads`, `stack`, `resolveThread`, `issueSearch`, `issueComment`, `issueTransition`, `labels`, `milestones`. `GITHUB_CAPABILITIES` is the GitHub set. |
| `ChangeRequestProvider` | `ChangeRequestProvider.ts` | `current`, `detail`, `create`, `updateBranch`, `merge`, `postComment`, `resolveThread`. Each call takes a `RepoRef` and an `AbortSignal`. |
| `IssueTracker` | `IssueTracker.ts` | `list`, `get`, `comments`. Each call takes a `TrackerSource` and an `AbortSignal`. |
| `ProviderRegistry` | `ProviderRegistry.ts` | `register`, `resolveChangeRequests(remoteHost)`, `resolveTracker(setting, remoteHost?)`. A project tracker setting wins over the remote host. |
| `RepoRef` | `ProviderTypes.ts` | `host`, `repo` (the provider path, for example `owner/name`) and an optional local `dir`. |
| `TrackerSource` | `ProviderTypes.ts` | `provider`, `host`, `project`: where a project reads issues from. |
| `IssueRef` | `ProviderTypes.ts` | `provider`, `id` and `key`. The key is the human text, for example `#12` or `ENG-12`. |
| `IssueQuery` | `ProviderTypes.ts` | `text`, `state`, `assignee`, `labels`, `author`, `sort`, `cursor`, `limit`. `IssueState` and `IssueSort` are the shared enums. |
| `IssuePage`, `CommentPage` | `ProviderTypes.ts` | `items` and an optional `nextCursor`. `IssuePage` also has an optional `total`. |
| `PrDetail` | `ProviderTypes.ts` | One `IPr` with its `checks`, `threads` and `stack` (null until the stack step). |
| `GhCliForgeAdapter` | `GhCliForgeAdapter.ts` | The GitHub provider. It implements the path-based `ForgeAdapter` and `ChangeRequestProvider` (id `github`, `GITHUB_CAPABILITIES`). The `RepoRef` methods use `repo.dir ?? repo.repo` as the checkout directory. |
| `GhCliIssueTracker` | `GhCliIssueTracker.ts` | The GitHub `IssueTracker` (see "GitHub issue tracker"). |

`IPr`, `IPrCheck` and the `git.pr.*` methods keep their names.

## GitHub issue tracker

`GhCliIssueTracker` reads issues through the local `gh` CLI. It never spawns `gh` in a test: tests inject a `GhRunner`, as for `GhCliForgeAdapter`.

- **One spawn per page.** `list` runs one `gh api graphql` call with an argument array (never a shell string): `-f query=`, `-f q=<search text>`, `-F first=<limit>` and `-f after=<cursor>` when there is one. A non-`github.com` host adds `--hostname`.
- **Search text.** `renderIssueSearch(source, query)` (`IssueSearchQuery.ts`) is a pure function. It writes `repo:<project> is:issue`, then `is:open` or `is:closed` (state `all` adds nothing), `assignee:`, `author:`, one `label:` for each label (quoted when it has a space or quote), the `sort:` qualifier (default `updated-desc`) and the free text last.
- **Cursor.** The cursor is the GraphQL `endCursor`. `nextCursor` is set only when `hasNextPage` is true. `total` is `issueCount`.
- **Detail and comments.** `get` reads `repository.issue(number)`. `comments` reads `issue.comments(first: 30, after:)`. A comment has `isBot` (the same rule as PR comments: `__typename` Bot or a login that ends in `[bot]`). An unknown issue rejects with `not_found`.
- **Unavailable is a value.** gh missing, gh not signed in, or a source that is not GitHub makes `list` return `{ status: "unavailable", reason, detail }`.
- **Parsers.** `GhIssueParse.ts` has `parseIssueSearch`, `parseIssueDetail` and `parseIssueComments`. An unexpected shape throws `bad_output`.
- **Fixtures.** Recorded output is in `tests/projects/fixtures/gh/`. `tests/projects/GhCliIssueTracker.test.ts` also runs the shared tracker conformance suite on it.

## Capabilities: the UI rule

The UI reads `ProviderCapabilities`. It never tests `provider === "github"`. A provider name is tested only inside that provider. If a feature differs between hosts, add a capability key in core and set it in each provider.

## Unavailable is a value

`ChangeRequestProvider.current` and `IssueTracker.list` return a status value when the forge cannot answer: `{ status: "unavailable", reason, detail }`. The `reason` is a `ForgeUnavailableReason`: `no_remote`, `unsupported_forge`, `cli_missing` or `auth_required`. The UI shows the reason text. Other failures reject with a `ForgeError`.

## Error codes

`ForgeErrorCode` (in `ForgeAdapter.ts`) has: `no_remote`, `unsupported_forge`, `cli_missing`, `auth_required`, `cli_failed`, `bad_output`, `timed_out`, `no_branch`, `rate_limited` and `not_found`.

- `rate_limited`: the provider asked the client to slow down.
- `not_found`: the pull request or issue does not exist. `detail` and `IssueTracker.get` reject with it.

## Cursor paging

`IssueQuery.cursor` is opaque. The provider makes it and reads it. The caller passes back the `nextCursor` of the last page and stops when `nextCursor` is missing. `limit` is the page size. A full walk returns each item once. `IssueTracker.comments` pages the same way.

## Cancel

Every provider call takes an `AbortSignal`. When it aborts, the call rejects with the signal reason. `abortable(signal, work)` in `GhCliForgeAdapter.ts` does this for providers that wrap a call without a signal. The cache key helper `cacheKey(provider, host, repo)` includes the host, so two hosts of one provider never share an entry.

## GitHub reads: one gh child per refresh

- `prDetail(repo, number)` is one `gh api graphql` call (`DETAIL_QUERY`). It returns the pull request, the check rollup of the last commit, the review threads, the plain comments and `rateLimit { remaining resetAt }`. The `IPr` of the result has full counts.
- A second call runs only when the review threads report `hasNextPage` (`THREADS_PAGE_QUERY`, with the cursor). The pages are joined; review threads stay before plain comments.
- The same query also lists the 100 most recently updated open and merged pull requests of the repository (`stackCandidates`). `buildPrStack` (in `GhForgeParse.ts`) walks the branch links of them: the parent of a pull request is the one whose head branch is its base branch. It goes up to the root and down the unique child path, and it stops where two children share a base. `PrDetail.stack` is `{ key, members, position, size }` (root first, two or more members, each with `isCurrent`) or null for a chain of one. It is null at once when `capabilities.stack` is false. A missing candidate list or a branch cycle gives a shorter chain or null, never an error. There is no extra `gh` call.
- A pull request that does not exist is a `not_found` `ForgeError`.
- `currentPr(repo)` is slim: one `gh pr view --json ...,statusCheckRollup` child. The check counts come from that rollup. The thread and comment counts are 0. The PR tab takes full counts from the detail read; the Changes pill needs only the slim form.
- `listChecks` and `listComments` are one detail read each (`gh pr checks` is not used).
- `GhCliForgeAdapter.lastRateLimit` is the last `rateLimit` value seen on a detail read, or null. A later cache step reads it.

## Add a provider

1. Add the id to `ProviderId` in core when it is new (GitLab is already there; Linear and Jira are there).
2. Write a `ForgeTransport`, or reuse one. Tests use a fake transport. Never start a real CLI in a test.
3. Write a class that implements `ChangeRequestProvider`, `IssueTracker` or both. Set `id` and a full `capabilities` object.
4. Register it: `registry.register({ changeRequests, tracker, hosts: ["gitlab.com"] })`. Hosts are lower case.
5. Run the conformance suite (below).
6. Add its host to the remote detection (`Remotes.ts`) when it is a code host.

## Conformance suite

The suite is in `tests/projects/helpers/ProviderConformance.ts`. It tests the interface behavior only. `runChangeRequestConformance(name, factory)` and `runIssueTrackerConformance(name, factory)` take a factory that returns a fixture. The fixture has the provider, a repo or source, a known and a missing number or ref, and a `makeUnavailable` switch. A tracker fixture needs at least 3 issues for the default query.

The suite checks: id and full capability set, status values, "unavailable" as a value, `not_found` for an unknown item, the shape of a known item, cursor round trip (each item once), ref shape, and abort.

`tests/projects/helpers/FakeProvider.ts` is an in-memory provider with both interfaces. `tests/projects/ProviderConformance.test.ts` runs the suite on it for Linear and Jira ids. To test a new provider, add a call in a test file:

```ts
runIssueTrackerConformance("gitlab", () => ({ provider, source, knownRef, missingRef, makeUnavailable }));
```

Run it with `bun test tests/projects/ProviderConformance.test.ts`. The registry has its own test, `tests/projects/ProviderRegistry.test.ts`.

## Cache

`ForgeCache` (`ForgeCache.ts`) holds forge reads in memory: at most 512 entries and 16 MB (size is the JSON length), the least recently used entry leaves first. The clock and the `publish` callback are injected.

- Key: `provider|host|owner/repo|kind|id`, made by `forgeKey` from `cacheKey` plus a `KeyKind` (`pr.current`, `pr.detail`, `issue.list`, `issue.item`, `issue.comments`). All pull request kinds start with `pr.`, so one prefix selects them.
- TTL (`ForgeTtl`): pull request and `current` 30 s, issue list 60 s, issue detail and comments 60 s, a merged or closed item 15 min, a failure or an `unavailable` value 5 s.
- Stale while revalidate: an expired entry is returned at once with `stale: true`, and one background refresh starts. A miss waits for the fetch. Equal keys share one in-flight call. A `signal` abort leaves the shared call running until the last waiter has left.
- Generation: a forced read (`force: true`) starts a new fetch. An older answer that arrives later never overwrites a newer entry, and an answer that arrives after `invalidate` is not stored.
- Failure: an error is cached 5 s and thrown again as the same object. A failed refresh keeps the stale value and waits 5 s before the next refresh.
- Rate gate: `noteRateLimit({ remaining, limit, resetAt })`. Under 10 percent left, `Background` and `Normal` reads do not refresh (a stale value is served; a miss throws `rate_limited`) until `resetAt`. `Interactive` always runs.
- Auth breaker: 3 `auth_required` errors on one `provider|host` open it for 60 s. Non-interactive reads then throw the cached `auth_required` error without a call. A success closes it.
- `invalidate(prefix)` drops the keys and calls `publish(prefix)`.

`CachedChangeRequestProvider` and `CachedIssueTracker` wrap a provider and a cache. They have the same `id` and `capabilities`. Reads take an optional last argument `{ force?, priority? }` (default `Normal`); the `...Cached` variants (`currentCached`, `detailCached`, `listCached`, `getCached`, `commentsCached`) return `{ value, fetchedAt, stale }`. Writes call the inner provider and then invalidate the `pr.` prefix of the repo. The option `rateLimit` reads limit info from a result and feeds the gate.

Counters: `forgeCacheHits` and `forgeCacheMisses` (see `docs/LOGGING.md`).

The host builds one shared stack with `createForgeStack` (`packages/host/src/methods/PullRequests.ts`): `GhCliForgeAdapter` (itself a `ChangeRequestProvider`) -> `CachedChangeRequestProvider` over one process-wide `ForgeCache`. `git.pr.current` reads `current`; `git.pr.checks` and `git.pr.comments` read `detail`, all at Interactive priority. The `publish(prefix)` callback of the cache is connected to the forge watcher: a write that invalidates the `pr.` prefix of a repo makes every watched pull request under it read at once (fire and forget). A prefix with no watch does nothing.

## Forge watcher

`git.pr.watch` and `git.pr.unwatch` (params `target`, `repo`, `pr_number`, `client_id`) hold a watch of one pull request for one client. A watch is keyed by `(provider, repo, number)` and held by a set of client ids, so two tabs share one watch. The client does not poll: the host reads on its own cadence and publishes `forge.pr_changed` (`{ repo, provider, number, revision }`) only when the normalized value changed.

| Case | Delay to the next read |
| --- | --- |
| a check is queued or in progress | 15 s |
| open, checks done | 60 s |
| merged or closed | 15 min |
| after failures | the delay doubles per failure, up to 15 min; a success resets it |

- Each delay has a jitter of plus or minus 10%. Reads use `Normal` priority; at most 3 reads run at once across all watches.
- The value (pull request, checks, threads) is hashed. The first read sets revision 1 and publishes nothing; each later change adds 1 and publishes once.
- Lease: a client id that is not renewed within 10 minutes is dropped. The app renews by calling `git.pr.watch` again on mount or when the window is visible again. A call on an existing watch does one read when the data is older than the cadence.
- The last client leaving (or its lease ending) stops the watch after 30 s.
- The service lives per host (`forgeWatchOf`, `packages/host/src/methods/ForgeWatchService.ts`) and is disposed with the host.
