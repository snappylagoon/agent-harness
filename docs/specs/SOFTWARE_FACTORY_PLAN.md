Status: concept draft (2026-12-09), nothing built, not scheduled. It starts after the projects base ([PROJECTS_AND_FORGES_PLAN.md](PROJECTS_AND_FORGES_PLAN.md), phases P1 to P4) is built. The pipeline is the owner's concept as stated in chat; the design below is a proposal and its open points need the owner's answers before any phase is scheduled.

# The software factory

## 1. Concept

The factory is not an issue and PR browser. It starts from one chat about a project:

1. **Discuss.** The user and an agent talk about the project in a single chat. As they talk, the agent creates issues.
2. **Plan and ground.** Each issue is planned and grounded in the app: its scope, the code it touches, the acceptance criteria, the dependencies on other issues.
3. **Work.** A workspace (a worktree and a session) is created to handle the issue.
4. **Pull request.** The work ends as a PR.
5. **Review.** The PR is reviewed.
6. **Merge queue.** Reviewed PRs enter a merge queue that tries to merge as many PRs as possible together.
7. **Staging.** The merged batch goes to a staging area.
8. **Release.** Only after staging does it go to the app (production).

The chat is the control surface; the stages are the factory line. Each stage has a state, an owner (an agent or the user) and a gate.

## 2. Depends on the projects base

| Needs | From |
|---|---|
| A project of one or many repos, each with git root, remotes and recognized forge | Projects P1 |
| A session bound to a project, tools running in its folder, its repos reachable | Projects P3 |
| A task folder per issue (one worktree per repo it touches), created and removed safely, with hooks | Projects P4 |

The factory adds no folder or git handling of its own. The projects base is multi-repo from the start (owner decision), so an issue may touch several repos, a PR is per repo, and the factory's records carry a repo name wherever a PR, branch or queue entry is concerned. One user for now; `teamRef` is not used and the projects plan leaves room for several people (`project_people`), so the factory records an `owner_id` and never assumes a single actor.

## 3. Pipeline stages and their parts

| Stage | What it needs | Prior art (under `references/`) | Existing in this repo |
|---|---|---|---|
| Discuss, create issues | A project chat mode; tools `issue_create`, `issue_update`, `issue_list`; a project context piece | t3code and Orca have no chat that creates issues | Tools registry, `TurnNote`, session types |
| Plan and ground | An issue record with plan, grounding references (files, symbols, related issues), acceptance criteria; a planning agent | Orca's `branchIntent` and linked items | Agents (`session_agents`), memory, session search |
| Workspace per issue | `new_per_run` worktree and a bound session, linked to the issue | Orca automations (`new_per_run`), worktree create with `--agent --prompt` | Projects P3 and P4 |
| PR creation | commit, push, open PR (`commit_push_pr` shape); auto-link a PR the agent opens itself | t3code `GitManager` and `PullRequestSyncReactor` | `runGit` only |
| Review | A review agent session, findings recorded on the PR, a pass or fail gate | Orca PR watch feeding the agent | Agents, sub-agent sessions |
| Merge queue | Batching, combined testing, bisecting on failure (4.3) | None | None |
| Staging | A staging branch or environment, a promotion gate | None | None |
| Release | A promotion from staging, a release record | None | None |

## 4. Design

### 4.1 Issues: where they live (the central decision)

Two models, and the choice shapes everything else:

- **Harness-owned issues.** The harness stores issues in its own tables (`issues`, plan, grounding, acceptance, state, links). Created in the chat first, optionally mirrored to the forge. The factory works with no forge at all.
- **Forge-owned issues.** The forge is the source of truth and the harness syncs it (connectors, polling, ETags, rate limits).

Recommendation: harness-owned, with an optional mirror to the forge. The concept starts in the chat, plans issues in the app and only then touches a forge; a forge-first model would make the forge's schema the limit. The mirror is a connector capability (4.2) added after the pipeline works locally. This is open point 1.

### 4.2 Forge connectors (moved from the projects plan)

Needed for PR creation, PR and CI state, and the optional issue mirror.

- A `connectors` registry (kernel), entry `{ recognize(remoteUrl), discovery, pullRequests, issues, capabilities, factory(options) }`, split as in t3code: a pure definition, an auth probe, a PR and CI API, an optional issue API. One plugin per forge (`plugin-connector-github`, then GitLab, then Bitbucket), each with a `credentialRef` option.
- Recognition uses the forge id the projects base already stores.
- Credentials: the `secret:` reference in the plugin row, then env (`GH_TOKEN`, `GITLAB_TOKEN`), then the forge CLI (`gh auth token`, `glab`). The token goes to child processes only and is registered with the redactor. No OAuth at first.
- One normalized `PullRequest`, `CheckRun` and `Issue` shape (Orca skipped this and regrets it). The forge's PR number is a field of the record, not its identity.
- Sync: a `HostLoop` job on `Runner.ts` with adaptive cadence (slow polling for quiet items, doubling backoff on failure, stop after a PR closes), ETag revalidation and a rate-limit reserve. A check state rolls up to passing, failing or pending. A PR watch wakes the owning session on a CI change.

### 4.3 The merge queue

The goal is to merge as many PRs as possible before staging. Proposed model, from the usual merge-queue designs (batching with a combined test):

1. A reviewed PR is marked ready and enters the queue, ordered by priority and dependency.
2. The queue builds a **batch**: the base branch plus the first N ready PRs merged in order into a temporary queue branch.
3. CI runs once on the batch. If it passes, all N merge into the base (or into the staging branch).
4. If it fails, the queue **bisects**: it splits the batch, tests each half, and merges the passing half. A PR that fails alone leaves the queue and goes back to its issue with the failure.
5. A conflict when building the batch sends that PR back to its worktree for a rebase by its agent.
6. Batch size adapts: it grows while batches pass and shrinks after failures.

Batch records, queue entries and their states are new tables, with one state enum per entity (the state-machine guards flag two booleans). The queue is a host loop that holds a lock per project, so two batches never build at once.

### 4.4 Staging and release

- The queue merges into a **staging branch** (or a staging environment reached by a deploy hook), not into the production branch.
- A staging gate runs: checks, an optional manual approval, an optional soak time.
- A passing staging state allows **promotion** to the release branch, recorded as a release with the PRs and issues it contains.
- Deploy hooks are commands per project, like the worktree setup hooks, run through the sandbox and approval path.

### 4.5 The chat

One project chat is the entry point: a session of a `project_chat` type, bound to the project. Its agent has the issue tools and can start the later stages (plan an issue, open a workspace, queue a PR) on the user's word. Later stages run in their own sessions, linked to the issue, so the chat stays readable. Status flows back to the chat as events, and a stage that needs a decision (a review that fails, a queue bisect that drops a PR) asks in the chat.

### 4.6 Event and automation model

Each stage change is an event (`issue.created`, `issue.planned`, `workspace.created`, `pr.opened`, `review.passed`, `queue.entered`, `batch.failed`, `staging.passed`, `release.created`). Automations are rules on those events (a prompt, an agent, a precheck, a workspace mode, a schedule), after Orca's model, and polling replaces webhooks.

## 5. Phases (proposed, to be reviewed)

| Phase | Scope | Acceptance |
|---|---|---|
| F1 | Issues (harness-owned), the project chat with issue tools, the issue plan and grounding record | Issues are created in a chat and planned, with no forge |
| F2 | A workspace per issue (worktree plus bound session), linked to the issue | An issue starts a worktree and an agent |
| F3 | The GitHub connector: PR creation, PR and CI state, the PR watch | The agent's work becomes a PR; a CI change wakes the session |
| F4 | The review stage and its gate | A review agent records findings and passes or fails the PR |
| F5 | The merge queue: batching, combined test, bisect | Several PRs merge in one batch; a failing PR is isolated, tested with a fake forge |
| F6 | Staging and release | A batch lands in staging and is promoted |
| F7 | Automations and event triggers; GitLab and Bitbucket; the optional forge issue mirror | A rule starts a stage on an event |

## 6. Tests

As in AGENTS.md: one behaviour per test, tables for rules (queue ordering, batch sizing, bisect outcomes, state transitions), shared constants for wire strings, `bun run test:guards` green. A fake forge (an in-memory connector) and a temporary git repository drive the queue tests. A golden case is added with F1 and with F5.

## 7. Risks

- **Untrusted content.** Issue, PR and CI text is attacker-controlled input to an agent: treat it like other external content, and put write actions (push, merge, deploy) behind approvals.
- **Scope.** This is a product, not a feature. Each phase must be useful alone.
- **Merge queue correctness.** Batching and bisecting need CI that is fast and deterministic; flaky tests make the bisect drop good PRs. A retry rule is needed.
- **Deploys.** Staging and release hooks run commands in the user's environment; they need the sandbox and approval path.
- **Rate limits and token scopes** differ per forge; capability flags must say what a connector cannot do.

## 8. Open points (need the owner)

1. Issues owned by the harness or by the forge (4.1)? The recommendation is the harness, with an optional mirror.
2. What is "staging" for a project: a branch, a deployed environment, or both? Who deploys?
3. What is "the app" at the end: the production branch, a release artifact, or a deploy?
4. Who reviews: an agent, the user, or both in sequence? Is there a required human approval before the queue?
5. Does one chat span the whole project, or one chat per project with issue sessions beneath it?
6. Does the queue run on the engine's machine, or against the forge's own merge queue where it exists?
7. Multi-repo is in the base. One queue per repo, or one batch across repos? An issue that touches two repos needs its PRs merged together (a linked set), so the queue entry is probably the set of PRs of an issue, and a batch is a list of such sets; the cross-repo CI test is the open part.
8. Staging for several repos: one staging per repo, or one staging for the project?
