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
| `GhCliIssueTracker` | `GhCliIssueTracker.ts` | The GitHub `IssueTracker` (see "GitHub issue tracker"). |
| `GithubChangeRequestProvider` | `GithubChangeRequestProvider.ts` | Adapts the existing `ForgeAdapter` (`GhCliForgeAdapter`) to `ChangeRequestProvider`. |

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

Every provider call takes an `AbortSignal`. When it aborts, the call rejects with the signal reason. `abortable(signal, work)` in `GithubChangeRequestProvider.ts` does this for providers that wrap a call without a signal. The cache key helper `cacheKey(provider, host, repo)` includes the host, so two hosts of one provider never share an entry.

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
