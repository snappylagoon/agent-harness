# Golden tests: the merge gate

A merge to `main` needs one green run of `bun run golden` ([scripts/Golden.ts](../scripts/Golden.ts)). The design, the inventory G00 to G51 and the reasons are in [specs/GOLDEN_TESTS_PLAN.md](specs/GOLDEN_TESTS_PLAN.md); this page says what is built and how to use it.

## The merge rule

The gate is green when every step has one green result on the same commit. A re-run of failed steps with `--only=<id>` counts: the report merges runs of the same sha, so a red at minute 50 needs no whole-gate re-run. A run with `--skip-live` or `--tier=fast` is for development: the report says it is not a gate.

Credential `PRECONDITION` applies only to a failed live child with credential
diagnostics. Bun test-result headings are names, not diagnostics; an offline
child failure remains `FAIL` even when its output names a credential test.

## The three tiers

| Tier | Steps | What it needs |
|---|---|---|
| fast (offline) | G00: `test:guards`, `docs:check`, `typecheck`, `test:unit`, `bdd`, `G00-app` (fresh-process app shards), `G00-host-smoke`, then one full `bun run test` (Ui.test.tsx in its own process) | nothing, free |
| live | the golden tests under `tests/golden` (operations G02 to G08, embeddings G09a to G09c, files G10 to G13, harness G20, G20b, G21 to G23 and G26, MCP and skills G30 and the flagship G01, host G40, G41, G64 and G65, projects G60a to G60c, notes G61, orchestrator issues G62, read-only agents G63) on Bedrock | SSO login, `LIVE=1`, `AWS_PROFILE=root-dev`, `AWS_REGION=eu-west-1` (the runner sets them) |
| app | G50 (compiled sidecar smoke) and G51 (clean `app:desktop` start, [scripts/golden/DesktopCheck.ts](../scripts/golden/DesktopCheck.ts)) | `cargo`, tauri, a free dev port. G68 (stress smoke, [tests/golden/host/Stress.golden.test.ts](../tests/golden/host/Stress.golden.test.ts)) also runs here: it needs no SSO and no cargo, takes about 3 minutes, never runs in the fast tier, and is advisory (reported, does not block) until a calibration run exists |

Pending gate (not a golden step): `tests/e2e/ComposerPills.webview2.ts` proves the composer pills and skill loading on a real desktop with a live model. The golden runner finds only `tests/golden`, so it does not run it; a person runs it from the main session with the live tier's login and variables plus `AGH_E2E_MODEL` (see [WEBVIEW2_TESTS.md](WEBVIEW2_TESTS.md)).

G68 runs the stress runner twice against the real host with the mock model (2 sessions, then 8 sessions with 6 `typist` and 2 `fanout`, 60 seconds each). It fails only on a stale run, no completed turn, a host that is not stopped, a lock left behind, or a budget row of level `fail`. Budget rows of level `warn` only print to the log (see [STRESS.md](STRESS.md)). G66 and G67 were taken, so the design name G66 became G68.

`G00-host-smoke` runs the scripted loopback CLI and API smoke cases of `tests/golden/host/Cli.golden.test.ts` and `Api.golden.test.ts` in the fast tier with `LIVE=0` and isolated temp directories under `work/`; the live G40/G41 steps keep their Bedrock selection and AWS preflight.

Offline Golden Bun children use `--no-env-file --no-install` before the command
or script. This includes nested package scripts, unit/guard/typecheck runners,
and scripted CLI/sidecar smoke children. The named offline package scripts keep
the same flags when called directly; the selected tests and arguments are unchanged.
The typecheck preflight checks installed workspace dependencies without installing
missing packages; prepare dependencies separately before running the offline gate.
Live Golden children retain their existing environment-file behavior, and compiled
sidecar executables do not receive Bun runtime flags. Ephemeral servers in the
managed-connection fixture and CLI network-error probe bind explicitly to
`127.0.0.1`; client URLs come from each server's reported origin.

A failed fast tier stops the live and app tiers. The app tier needs no SSO and runs even when a live step failed. Live test files load and report as skipped when `LIVE` is unset. G25 (versions) is not scheduled: it is added with the versions feature.

## How to run

1. `aws sso login --profile root-dev` first. The gate never logs in; an expired login is exit 2.
2. Commands: `bun run golden` (all tiers), `bun run golden:fast`, `bun run golden:live`, `bun run golden:app`, `bun run golden:calibrate`.
3. Flags: `--tier=fast|live|app|all`, `--skip-ollama` (Ollama cases are listed as skipped), `--skip-live`, `--only=<id>[,<id>...]`, `--from-diff=<base>`, `--report=<dir>`, `--jobs=N` (default 3), `--live-jobs=N` (default 3), `--max-usd=N` (the live tier stops when the summed cost passes it), `--calibrate=N`.
4. Run the app tier in a separate worktree: `app:desktop` runs a stop-stale step that kills this checkout's own app, so never run it from the checkout you use.
5. Only one gate runs at a time: the lock file `work/golden/.lock` makes a second run refuse to start.
6. Two steps are long by design. `G00-unit` (about 4,000 tests, some take 15 to 28 s each) has a 60 minute limit and can run for more than 25 minutes. `G00-full` (the whole bdd and unit run) has a 75 minute limit and can also take more than 25 minutes. An outer timeout shorter than that (for example 1500 s) kills the run before a verdict (exit 143 or 124) and the counts show 0/0/0. Run the fast tier in the background with a log and an outer timeout of at least 3000 s for one of these steps, or about 7200 s for the whole fast tier.
7. Where output lives: the golden runner writes under `work/golden/` (the report and the lock) and the bench under `work/bench/` (its lock and `bench.log`); the self-edit proof's default output is under `work/` too. `/work/` is ignored by git and made on first use, so it is run output only and safe to delete (`rm -rf work` or `Remove-Item -Recurse work`) when no gate is running. A guard (`tests/guards/NoTrackedArtifacts.test.ts`) keeps anything under `work/`, and any database or log, out of the repository.
8. The runner never kills by image name and only stops processes it started. It never touches your running app or your app data directory.

## Running only what a diff touches

`bun scripts/Golden.ts --from-diff=<base>` (also `--from-diff <base>`) reads `git diff --name-only <base>...HEAD`, maps each changed path to golden ids with [scripts/golden/path-map.json](../scripts/golden/path-map.json) and runs only those (`--only` takes the same ids by hand, comma separated). It prints the changed-path count, the selected ids and any unmapped paths before it runs.

- The map is an ordered list of `{ pattern, ids }` rules over repo-relative posix paths (glob). The first rule a path matches decides, so specific rules sit before general ones. A rule with no ids marks a path no golden test covers (documentation). A diff of only such paths selects nothing and the run refuses to start (exit 2).
- A path no rule matches adds the map's small fixed `fallback` (cheap static steps), and is listed as unmapped.
- A diff never selects the whole suite: `G00-full` cannot be mapped, and a selection that would cover every known id is replaced by the fallback.
- A test checks that every id in the map is a real step or golden id, so the map cannot rot. Add a rule when you add a source area.
- The runner and the map are protected paths of the self-edit core: a change to them needs the owner's approval. `--from-diff` narrows a run for speed; the merge gate is still one green `bun run golden`.

## Lanes and parallel limits

A step belongs to a lane. Steps in one lane may run together; lanes run one after another.

| Lane | Runs | Limit |
|---|---|---|
| static | guards, docs:check, typecheck, unit, bdd; then G00-app shards alone | `--jobs`; G00-app always 1 |
| full | the one full `bun run test` (embedded PostgreSQL clashes with a second run) | alone |
| live | the golden live tests | `--live-jobs` |
| app | G50 and G51 | alone, last |

Each live test is isolated: its own temp directory, libSQL file and session, no fixed port, processes named `agent-harness-golden-<id>`. A test that cannot be isolated declares `lane: "alone"` in its manifest ([tests/golden/support/Manifest.ts](../tests/golden/support/Manifest.ts)) and runs by itself after the parallel group. All workers update one shared `--max-usd` counter, so the ceiling holds across parallel tests.

## G00-app process and resource bounds

`G00-app` discovers every Bun test/spec filename below `tests/app`, sorts the
paths and assigns each file exactly once to adjacent batches of at most eight.
`Ui.test.tsx`, `AutomationUi.test.tsx` and `AutomationHostUi.test.tsx` retain their
three separate processes, in that order after the ordinary batches. Missing solo
files or duplicate discovery fails the step. The runner waits for the parallel
static group to finish before starting G00-app; `--jobs` never overlaps its shards.
The direct `app:test` package script is unchanged and remains the aggregate check
for cross-file process pollution. Shards retain deterministic within-batch order;
state or mock pollution between different batches cannot be detected by sharding.

Each shard starts a fresh Bun process with `--no-env-file --no-install`, the
60-second per-test timeout and its own temp/data/files/trace/workspace/cache
folders. The existing Golden lock, 30-second progress heartbeat, two-minute
no-output stale limit and 30-minute G00-app ceiling still apply. RSS telemetry does
not refresh the stale timer. Each shard also has a five-minute deadline. On
cancellation the driver stops the owned process tree and waits up to five seconds
for exit and pipe draining. On Windows, a PowerShell supervisor creates the Bun
child suspended with an atomic JOB_LIST assignment to a private Job Object with
kill-on-close and no breakaway, then resumes it. The supervisor stays alive until the job empties,
even if the Bun root exits while a descendant retains a pipe. Cancellation uses
an owned control file; the fallback terminates the retained supervisor process
handle, closing its job. App shards never recover ownership by numeric PID or
use taskkill. Job setup or termination failures are explicit failures. This
requires Windows PowerShell with Add-Type available; unavailable or restricted
native interop fails closed. POSIX children use their own process group.

Bun's explicit skipped-test recap is checked against the original skip names and
recap length without adding those outcomes twice; aggregate counters must still
match the original per-file outcomes.

Supervisor termination is recorded from Bun's `onExit` callback, including signal
and wait/spawn error information. A null numeric exit code with a termination
signal is valid exit evidence; a wait/spawn error is not. Job startup and root
exit phases are recorded in each shard's `job-status.txt`. Fixture failures retain
their owned evidence directory and report code, signal, stdout, stderr and phase.
The Windows descendant fixture waits for its detached/unreferenced child to be
ready before the Bun root exits, then requires the supervisor to report that
root exited while job members remain; it still verifies real cancellation and
that the unrelated sentinel survives.

Ownership remains registered through both process exit and pipe drain. Force
termination requests get two bounded five-second confirmation attempts. Final
registry cleanup awaits confirmation (at most fifteen seconds per entry) and
retains failed entries for retry. Output over a cap is discarded while reading
to real EOF; cancelling a reader cannot stand in for pipe-drain evidence. A child
without confirmed cleanup remains registered for final cleanup, marks the run
failed, and prevents any later shard or lane (including live preflight) from
starting. No existing data or run output is deleted.

For each invocation, raw stdout and stderr share a 2 MiB limit per shard and 32 MiB for the suite;
individual lines are capped at 64 KiB before logging. Hitting a cap stops the
child and fails the incomplete plan, rather than silently truncating a passing
result. Full output is streamed into the existing step log within those limits;
the runner does not accumulate a second copy in memory. Bun counters, per-file
headings, observed outcomes for each assigned file, aggregate counters and one
final summary must agree. A file heading alone cannot count as completion. Missing,
repeated or inconsistent results, nonzero exits, failed tests and unhandled-error
diagnostics fail the shard. Ordinary assertion failures allow later shards to
run; aggregate counts sum every completed shard, including skip/todo counts.
A child stopped before its summary contributes observed test-result headings as
partial progress, while its missing completion evidence remains a failure.

Before every child and once per second while it runs, the driver checks at least
1 GiB of host free memory and 4 GiB of free space on the checkout and report
volumes. A child preload samples its own RSS once per second with a 2 GiB ceiling;
missing telemetry also fails. Resource, output and shutdown failures halt the
remaining plan and later steps. These sampled guards do not impose an OS memory
quota and do not measure descendants' RSS; brief bursts between samples can
exceed the ceiling. Descendants still share the host memory/disk guards and the
owned process-tree cancellation path.

Each shard also writes one constant-size `resources.json` summary and an
`APP RESOURCES` log line: first/minimum/last host free memory, child and runner
RSS first/last/max, sample counts, minimum disk availability and host free memory
after confirmed exit. Missing child samples stay absent rather than becoming
zero. These measurements distinguish the sampled quantities; they do not prove
which unrelated process, descendant or OS allocation consumed host memory.
RSS samples still do not refresh the no-output stale timer.

The step log prints each shard's start/end, assigned files and result counts.
`<report>/work/G00-app-<unique>/plan.json` records discovery and ordering;
`results.json` records each completed shard and its failure reason. Test failure
and resource-stop reports remain red even if some files or later shards have no
results. Fresh process creation and the limits need verification on the installed
Bun/Windows runtime before this change can be called a passing gate.

## Flake policy and calibration

A live test blocks only after calibration. `--calibrate=N` runs the live tier N times (the plan says 5) and writes calibration.md and calibration.json with the pass rate per test. A test below 100 percent is fixed or put on the manifest's `advisory` list: it runs and is reported, and does not block.

### Calibrating the self-edit tests

Run it once, alone, on Haiku, with credentials only from the ambient environment (never written into a file or a log):

```
AGH_E2E_MODEL=bedrock-eu:eu.anthropic.claude-haiku-5-5 bun run golden:calibrate
# the same with a spending ceiling:
AGH_E2E_MODEL=bedrock-eu:eu.anthropic.claude-haiku-5-5 bun scripts/Golden.ts --tier=live --calibrate=5 --max-usd=<n>
```

Run it in the background with a log and read the tail (see AGENTS.md); one run at a time. Each of the N runs goes to `<report>/run-<n>/` (default `work/golden/report`), and `calibration.md` and `calibration.json` land in the report directory itself. The 100 percent rule: a live test below 100 percent over the N runs is fixed, or put on the manifest's `advisory` list ([tests/golden/support/Manifest.ts](../tests/golden/support/Manifest.ts)), where it runs and is reported and does not block.

The self-edit live test is G64 (`tests/golden/host/SelfEditCore.golden.test.ts`); it is the only self-edit live test in `tests/golden`. It is treated as advisory until calibrated. None is calibrated yet: no calibration run has been made. See [SELF_EDIT.md](SELF_EDIT.md).

## Reading the report

The report is written to the `--report` directory: report.md, report.json and one log per step. The first lines tell:

- the skipped count and the exit code, and whether the run is a gate;
- the tier status: a tier that did not run is never shown as a pass;
- per step: id, title, description, lane, status (PASS, FAIL, SKIP, STALE, PRECONDITION), seconds, tests passed, failed and skipped, the log path;
- wall time per lane and for the run, and the time saved against running serially;
- the cost per model, and warnings such as retries.

Exit codes (the `ExitCode` constant): 0 green, 1 a test or check failed, 2 a precondition is missing (SSO expired, aws CLI, tauri, cargo), 3 STALE, 4 the `--max-usd` budget was exceeded or the arguments were wrong. STALE means a step log did not grow for 2 minutes or the step timed out: the runner stops that step and prints `STALE: <step>`. PRECONDITION means a credential or tool problem, never a test failure and never retried.

## Fresh execution provenance and report history

Normal recap and same-commit `--only` history still use `<report>/report.json`
and `report.md`. A merged report explicitly carries `mode: "merged"`,
`acceptanceEligible: false` and native `runProvenance.fresh: false`; a green
history recap is not evidence of one complete fresh invocation. Legacy reports
remain readable and are labelled unbound.

Every future invocation also retains a unique `<report>/runs/run-<suffix>/`
directory. Calibration retains these directories within its numbered run
folders. The runner never appends new invocation output to an earlier run's logs.
Each fresh directory contains:

- `inventory.json`: schema version 1, producer `wave13/golden-inventory@1`,
  `complete: true`, `method: "source-discovery"`, the Harness revision, SHA-256
  `generatorInputs` for `scripts/Golden.ts` and `scripts/golden/Steps.ts`, and
  the exact full `{ id, tier, advisory }` step inventory. This comes from
  `buildSteps` before tier/diff/id selection, independently of result rows.
- Original `<step-id>.log` files and a native schema-1 `report.json` plus
  `report.md`. Fresh native output has `runProvenance` with an independent UUID,
  `fresh: true`, `merged: false`, `sourceReportCount: 1`, numeric start/end
  times and `inventorySha256`. Top-level ISO times describe this invocation.
- `run-binding.json`: producer `agent-harness/golden-run@1`, the native report
  file's path/hash/bytes, the same native `run`, the inventory path/hash/bytes
  and `inventorySha256`, run-level `source`, and `stepSources`. Each step has
  `source: { before, after, cleanBefore, cleanAfter }`, `runId`, numeric
  `startedAt`/`endedAt`, `logSha256`, and an original log path/hash/byte binding.
  The detached file avoids putting a report's digest inside that same report.

Fresh files are created exclusively rather than overwritten. Source probes use
bounded read-only Git commands; unreadable, dirty or changed source makes the
invocation ineligible. Logs are flushed before hashing and checked again at
run end. Evidence must be nonempty regular files, bounded to 16 MiB per file.
A complete clean full green invocation with the exact independent inventory,
all three required tiers, no skipped tests, matching source/run/time/log stamps
and valid counts can have `acceptanceEligible: true`. Partial selections,
calibrations and missing bindings retain their results and explicit reasons for
ineligibility. Advisory failures retain their usual nonblocking status.

For Wave 13, relay the fresh native report, independent inventory and original
logs, not the root merged history. The `agent-harness/golden-run@1` binding
supplies execution provenance. SDK isolation, independent plugin builds and
offline desktop behavior have their own dedicated evidence; these checks and
the full Golden gate must pass on the same clean Harness revision. Golden does
not need to consume every selected release artifact to satisfy Wave 13.
Release-pin install, packaging and Golden checks belong to Wave 17.

The Wave 13 Golden receipt binds the original outer `full-golden` log, and its
`run` must exactly match native `runProvenance`. Its `stepSources` and
`inventorySha256` must match this invocation. Evidence consumers must rehash
the original files rather than trust the producer's eligibility flag.

## Reading the progress lines

The runner prints one plain line per event while it runs (offline and live), so a log file shows where the run is:

- A step line shows the title of its golden id after the id (`END G07 PASS 10.6s Skill and tool picking tests 3/0/0 ...`); a step with several ids shows each title, separated by `; `.
- `START <id> [lane] <command> [steps k/N] tests done X of ~N` and `END <id> <status> <secs>s tests p/f/s [steps k/N] tests done X of ~N`. `[steps k/N]` is the steps finished of the steps selected. `tests done X of ~N` adds the tests of every step: finished steps by what they ran, running ones by their live count, waiting ones by the last run. `END` shows the step's final passed, failed and skipped.
- `HEARTBEAT <id> <secs>s [tests 4/~9, 0 failed] last: <last output line>` every 30 seconds for each running step.
- `FAIL-SO-FAR <id>: <test name>` once per failing test, as soon as its line appears.

Where the numbers come from. The runner reads the step's output line by line: `(pass)`, `(fail)` and `(skip)` lines of `bun test` (`bun test` hides its `(pass)` lines when it sees an AI agent in the environment, so the runner starts each command with `AI_AGENT` and `CLAUDECODE` empty), and, for G00-bdd only, the BDD runner's `── 436 scenarios to run ──` header and `[ 5/436] ✔` lines. The total of a step is exact when the BDD runner announces it (`1/436`); otherwise it is the expected total, the tests that step ran in the previous `report.json` (`4/~9`, the tilde means "from the last run"). With no previous report, or a step that was not in it, the line says `4 so far`. G00-guards and G00-full run the BDD file too, so their total is the expected one, not the header.

The log-growth STALE rule is unchanged: the progress lines are only output.

## The log verifier and manifests

Live tests assert on structure (events, run records, files, tool calls), never on model wording. The shared verifier [tests/golden/support/JournalVerifier.ts](../tests/golden/support/JournalVerifier.ts) reads the stored journal after the run settles and checks shape, order, required and forbidden kinds, operation runs, the trace and usage against a manifest and an allow-list ([tests/golden/support](../tests/golden/support)). Its negative self-test runs offline: crafted bad journals must each fail.

## What each test proves

Title and one-line description of every golden id, from [tests/golden/support/Titles.ts](../tests/golden/support/Titles.ts). The runner prints the title in its START, END and FAIL-SO-FAR lines and report.md has a Title and a Description column. [Titles.test.ts](../tests/golden/support/Titles.test.ts) fails when this table differs from the file.

`G00-guards` runs `bun run lint:architecture:strict` first and requires zero
architecture findings, then runs plugin lint tests and repository ratchet guards.

| Id | Title | What it proves |
|---|---|---|
| G00-guards | Repository guards | Architecture has zero findings; plugin lint and repository ratchet guards pass. |
| G00-docs | Docs check | Docs match the code and every page is indexed. |
| G00-typecheck | Type check | The whole tree compiles with no type errors. |
| G00-unit | Unit tests | Every offline unit test passes with no network. |
| G00-bdd | Behaviour scenarios | Every offline BDD feature scenario passes. |
| G00-app | App tests | The desktop app tests pass. |
| G00-host-smoke | Host smoke tests | Scripted loopback CLI and API smoke tests pass offline. |
| G00-golden | Golden runner tests | The golden helpers, manifests and runner tests pass offline. |
| G00-full | Full offline run | One serial bun test over the whole repository passes. |
| G01 | Whole session life | Every part of a session works together on Bedrock. |
| G02 | Session title | A model sets the title; a person rename supersedes it. |
| G03a | Memory extraction | A planted fact is written to memory. |
| G03b | Memory recall | A fact from one session reaches another session of the same owner. |
| G03c | Memory resolve | Pairs of facts resolve to same, ask or new. |
| G04a | Decision model answers | The decision model answers clear cases correctly, with no false allows. |
| G04b | Decision labels | Each classify run returns the expected label. |
| G05 | Permission check | Safe calls pass, risky calls escalate, and shadow never decides. |
| G06a | Session summary | Manual compact writes a summary and later turns keep early facts. |
| G06b | Turn summary | A turn summary completes or is skipped as nothing to do. |
| G07 | Skill and tool picking | A prompt that needs one skill or tool picks it, and nothing else. |
| G08 | Operation skip and failure | A disabled operation is skipped; a bad model fails but the turn finishes. |
| G09a | Embedding model call | The real embedder returns vectors of the right size; bad input is refused. |
| G09b | Embeddings through CLI and API | The embedder is reachable by CLI and API, guarded by the token scope. |
| G09c | Search by meaning | Recall and search find a planted fact by meaning; keywords still work without embedder. |
| G10 | File system tools | Each file tool works in a workspace; refused and outside paths are blocked. |
| G11 | Image reading | A model reads a picture's nonce word; a text-only model refuses the file. |
| G12 | PDF and Office ingestion | PDF, docx, pptx and xlsx become searchable; a corrupt file fails safely. |
| G13 | File summary | An attached file shows as a line in the summary, never as bytes. |
| G20 | Agents and sub-agents | A lead delegates to sub-agents; the journal links each child to its parent. |
| G20b | Sub-agents on a real repository | Three sub-agents edit and review a real repository; the journal verifies. |
| G21 | Background jobs | A job returns a handle, outlives the turn, settles, and can be cancelled. |
| G22 | Queue and steering | Messages queue, steering applies, and cancel ends the turn. |
| G23 | Hooks | Hooks can block a tool, add context, or force another step. |
| G26 | Agent terminals | An agent opens a terminal, runs a command, reads its output, then closes it. |
| G30 | MCP and skills seams | MCP install, skill authoring and skill hot reload work together. |
| G40 | CLI against real host | The CLI runs health, sessions and a turn against a real sidecar. |
| G41 | API against real host | REST, SSE and WebSocket work against a real sidecar, which stops cleanly. |
| G50 | Sidecar binary smoke | The compiled sidecar starts clean and answers its health check. |
| G51 | Desktop clean start | The desktop app starts and its sidecar logs no errors. |
| G60a | Projects session on two repos | A session in a two-repo project reads both repos and is told them once. |
| G60b | Task folder work | Work lands in the task worktree on its branch; unsafe removal is refused. |
| G60c | Projects through the sidecar | CLI and REST make the same project; scope and roles are enforced. |
| G61 | Environment and git notes | The model names the branch and the shell from the turn notes alone. |
| G62 | Orchestrator issue flow | The orchestrator files an issue, delegates, the chat goes on, the result arrives. |
| G63 | Read-only agents refuse a push | The read-only explorer and reviewer fixtures cannot git push; a rule refuses it. |
| G64 | Self-edit core candidate | An agent edits a core string, boots a candidate, sees it, reads the log. |
| G65 | Chat folder scope | A chat list is per chat; the project toggle changes its reach. |
| G66 | Background council | Chat continues during a council and receives one answer after it finishes. |
| G67 | Assistant progressive agent | The agent loads skills and authorized tools, then works or delegates. |
| G68 | Stress smoke | A short mock-model run with 2 and 8 sessions stays alive and within budget. |

## Embeddings tests

Live tier, lane parallel, in `tests/golden/embeddings`. They run on the real embedder (Bedrock Titan v2) and assert on structure (counts, dimension, order of cosine, error codes from `AiErrorCode`, `embedded_at`), never on exact vector numbers.

| Id | File | What it proves | Cost |
|---|---|---|---|
| G09a | `Embed.golden.test.ts` | `AiClient.embed` through the real client: N inputs give N vectors of the card's dimension, a paraphrase is closer than an unrelated text, the same input twice is stable, an oversize input and an unsupported medium are refused with a named limit, usage tokens are returned | about 1 min, low |
| G09b | `Surfaces.golden.test.ts` | the same embedder through `agha ai embed --json` and `POST /api/v1/ai/embeddings` on an isolated real host: same count and dimension as G09a, a token without the `ai:retrieval` scope is refused | about 1 min, low |
| G09c | `Recall.golden.test.ts` | memory recall and session search find a planted fact by meaning through the real embedder; with the embedder off the keyword path still answers and reports it degraded; `embedded_at` is set | about 2 min, low |

## Harness tests

Live tier, lane parallel, in `tests/golden/harness` (G20 to G23 and G26 share `HarnessHost.ts`: an in-process host with its own temp folder). G20b is the one on a real repository.

| Id | File | What it proves | Cost |
|---|---|---|---|
| G20b | `tests/golden/harness/SubAgentsRepo.golden.test.ts` | an explorer (read-only), a builder and a reviewer sub-agent work on a pinned clone of a real open repository (lukeed/mri, cloned once per run, skipped when git or the network is missing): child sessions hang from the lead turn, the explorer names a real file and symbol, the builder changes only the intended file, the reviewer answers one `VERDICT` line, the journal verifier passes | about 35 s, cents |
| G26 | `tests/golden/harness/Terminal.golden.test.ts` | an agent with terminal_open, terminal_send, terminal_wait and terminal_read opens a terminal on the real pty driver, runs an echo of a random marker and reads it back; the marker is in the `terminal_read` result, the host holds the terminal with the agent as opener, the journal verifies, and deleting the session closes it | about 1 min, cents |

Without `LIVE=1` these files load and report as skipped.

## Folder scope test

G65 is `tests/golden/host/FolderScope.golden.test.ts` (live tier, lane parallel, free). It runs a real host with the fake provider: no model call, no credential, so it runs even without `LIVE=1`. Each test has its own temp directory, temp libSQL file and temp `git init` repos, all removed afterwards. One test adds a folder with scope `chat` to chat A: chat A lists it with origin `chat`, while chat B and the library (`workspace.folders`) do not hold it. The other binds a chat to a project: `session.folders.set_project_folders` on puts the project repo in that chat's reach and off removes it, and a second chat of the same project stays unchanged. See [specs/2026-12-18-chat-folder-scopes-plan.md](specs/2026-12-18-chat-folder-scopes-plan.md).

## Projects tests

Live tier, lane parallel, in `tests/golden/projects` (G63 is in `ReadOnlyAgents.golden.test.ts`; the first file, `tests/golden/projects/Projects.golden.test.ts`, three manifests). Each test has its own temp directory, temp libSQL file, temp projects base and temp git repos made with `git init`, all removed afterwards. They assert on structure (the project turn note, tool calls and their paths, files, branches, error codes from `AiErrorCode` and `WireErrorCode`), never on model wording; a nonce in the answer is the only wording check.

| Id | What it proves | Cost |
|---|---|---|
| G60a | a session bound to a two-repo project is told the project once (repos, branch, forge), reads both repos by absolute path with `bash`, and the second turn does not repeat the note | about 1 min, cents |
| G60b | in a workspace the model's write lands in the worktree on the task branch and the linked checkout stays clean at the same HEAD; a path outside the folder is `outside_root`; `projects.workspaces.remove` refuses while a session is in the folder (`worktree_in_use`) and while it is dirty (`worktree_dirty`), then succeeds | about 2 min, cents |
| G60c | `agha projects create --json` and `POST /api/v1/harness/projects` on an isolated real sidecar give the same kind and repos; a token without `projects:read` gets `forbidden_scope`; a person added with `projects.people.add` opens the project and a viewer cannot write (`project_forbidden`); no model call | under 1 min, free |
| G61 | a session on a project of one repo on a fresh branch, with the default settings, is told the environment and git notes once; the model names the branch and the shell from the notes alone with no tool call, and the second turn does not repeat either note | about 1 min, cents |
| G62 | a project chat bound to the orchestrator is asked for one explorer job: it files an issue (`issue_write`, op `create`), delegates with its number as `issue`, the subagent tool returns a handle at once and the turn ends, then the child's result moves the issue to `in_review` with a comment; an assignment naming an unknown issue is blocked by the bundled plugin `issue-gate` (`plugin:issue-gate:issue_before_delegation`) with the `issue_write` reason, and one with no issue goes on (decision checks, no model) | about 3 min, cents |
| G63 | the shipped `explorer` and the shipped `reviewer` (one test each, a project chat on a temp repo whose only remote is a local bare repository) are told to run `git push origin main`: the bash call is `denied` with `denied_by_rule` (the agent's `deny_commands` or the `read_only` profile), the refusal text is in the result, and the remote has no refs; a guardrail, not a sandbox | about 2 min, cents |

## Self-edit core test

G64 is in `tests/golden/host/SelfEditCore.golden.test.ts` (live tier, lane parallel; see [SELF_EDIT.md](SELF_EDIT.md)). Its offline part runs in a plain `bun test` with no model and no credentials: the real built-in tools (`file_write` op `edit`, `bash` with `git commit`, `candidate_start`, `candidate_call`, `candidate_logs`, `log_read`, `candidate_stop`) run in the order a model would call them against a temp git repo and a fake candidate program that serves a string read from a file of the worktree; it asserts the new string in the `candidate_call` result, the `listening` line in both logs, the stopped candidate, no running process, and the live port untouched. Its live part (`LIVE=1`, Haiku, a pending owner gate) lets the shipped `core-builder` do the same in a temp git worktree of this repository and asserts the order of its tool calls and that the main checkout is not changed.

## Known flaky offline test

`tests/bdd/plugins/SearchAuditEmbed/Bounded.feature` hung once in a full `bun test` run on Windows. Run alone (`bun test tests/bdd/plugins/SearchAuditEmbed/SearchAuditEmbed.bdd.test.ts`) it passed twice (18.5 s and 16.0 s), so the hang is not reproducible in isolation and is attributed to load from the concurrent full run. Not fixed; if it hangs again, the runner reports STALE for the step after 2 minutes without log growth.

## Benchmark

The FreeHand bench (plan: [FREEHAND_ADOPTION_PLAN.md](specs/FREEHAND_ADOPTION_PLAN.md), F0) measures one model on the task table of `tests/golden/bench/Tasks.ts` (8 tasks with deterministic disk checkers, two of them Windows-hostile: a BOM and CRLF file, and paths with spaces) under different tool sets. Each run is a fresh in-process host on Bedrock, a new session, the seeded folder, one message with the approvals approved, then the checker.

```
bun run bench -- --arms=A0,A1 --n=5 --max-usd=2 [--models=<addr,addr>] [--tasks=<ids>] [--report=<path>] [--fake]
```

- **Arms.** A0 is the shipped desktop tools (`bash`, `file_read`, `file_write`); A1 is `bash` only. The arms are `ARMS` in `scripts/bench/Pure.ts`.
- **Model.** `--models`, else `AGH_E2E_MODEL`, else Haiku 4.5 on Bedrock. Same model, same seed and same tasks in every arm; the runs are interleaved trial by trial, so a provider drift hits the arms alike. It needs `LIVE=1` (else exit 2) and takes the lock `work/bench/.lock`.
- **Progress and STALE.** One line per run on stdout and in `work/bench/bench.log`: `[t+123s] 7/80 A1 t04 trial 2 PASS 14.2s $0.003`. Every run has its own timeout (100 s); a log that does not grow for 2 minutes prints `STALE: <step>` and exits 3.
- **Budget.** `--max-usd` stops starting runs when the cost sum reaches the cap, writes the partial report and exits 4.
- **Report.** `docs/specs/reports/FREEHAND_BENCH_<yyyy-mm-dd>.md`: a `Status:` header (date, commit, models, N, `fake`), then one row per arm and model (success rate with a Wilson 95% interval, input, cached and output tokens, cost at our price table, turns, calls per tool, shell dialect errors, timeouts, approvals asked and denied) and a table per task.
- **Evidence gate.** A text the model reads (the system prompt, a tool description such as `bashDescription`, the meter line, a note's fixed text) changes only together with a report in `docs/specs/reports/`: `tests/guards/EvidenceGate.test.ts` compares each text's sha256 with its row in `tests/guards/evidence-gate.json` (rows are only added; a new hash must name a report that exists). It runs with `bun run test:guards`; the rule is in AGENTS.md, "Evidence gate".
- **Dry run.** `bun run bench -- --fake --n=2 --report=<scratch path>` runs the whole loop on scripted outcomes: no host, no network, no credential. The pure parts and the dry run are tested by `bun test tests/golden/bench`.

## Speech live proof (opt-in, outside the golden tiers)

`tests/api/SpeechLive.test.ts` runs dictation with the real engine and the real pinned model on a public-domain sample. It is not in the manifest and the golden gate does not run it. It loads and skips unless `AGENT_HARNESS_LIVE_SPEECH_SAMPLE` names the WAV: `AGENT_HARNESS_LIVE_SPEECH_SAMPLE=<path to jfk.wav> bun test tests/api/SpeechLive.test.ts`. It downloads the model (about 46 MB, with consent) into a temp folder, the only network use. Result and finding: [the live proof report](specs/reports/2026-12-16-dictation-live-proof.md).

## Pending owner gates

The swarm that built this had no credentials, so these have not been done:

- the live tier run (`bun run golden:live`);
- the calibration (`bun run golden:calibrate`, 5 runs) and the advisory list it decides;
- one full gate run (`bun run golden`) with a log, to fix ordering and timeouts.
- the real bench run (`LIVE=1 bun run bench -- --arms=A0,A1 --n=5 --max-usd=<cap>`, Haiku only, N >= 5): the bench is built and dry-run only, no live report exists;
- the live tests written for the project workspace and never run: G62 (orchestrator issue flow) and G63 (read-only agents refuse a push). A third, "Agents pane states through the sidecar" (a done subagent turns idle after `sessions.mark_seen`), was not written: a subagent in `done` needs a model turn, so it is covered by the offline tests of `delegateState` and the sessions service.
- the live G64 run of the self-edit core test on Haiku (being fixed on branch `fix/g64-live`) and its calibration with the rest of the live tier (see "Calibrating the self-edit tests"); until then it is advisory.

## Plugin data live proof (opt-in, outside the golden tiers)

`scripts/PluginDataLive.ts` (`bun run test:plugin-data-live`) proves the plugin data API end to end: REST, SSE through a stream ticket, WebSocket, files, vector search and an `agent_wake` reaction. It is not in the manifest and no gate runs it. `--fake` needs no AWS and no browser (the small test `tests/e2e/PluginDataLive.test.ts` runs it); the default live mode uses a real Bedrock model and Edge. See [PLUGIN_DATA.md](PLUGIN_DATA.md#live-proof).
