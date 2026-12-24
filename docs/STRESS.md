# Stress runs: `bun run stress`

`bun run stress` starts one isolated host with the mock model and drives it with personas for a set time. It then prints a metrics summary and writes a JSON result. It is the breadth runner of the host scale plan ([plan](specs/2026-12-23-host-scale-and-stress-plan.md), [design](specs/investigations/2026-12-23-stress-test-design.md)). The scenarios R1 to R12, the budgets, the reports and the breaking-point search come in step x6. This page covers what is built now.

## What a run does

1. It takes the run lock (see below). While it waits, it prints a line.
2. It starts the host (`bun apps/agent-harness-api/src/Sidecar.ts`) with the profile `stress-mock-wide` (the `stress` mock provider, no network, no paid model). The host runs at below-normal priority.
3. It starts the metrics collector: the latency of each driver call, the error codes, the RSS of the host process and a digest of `host.log` (`scripts/stress/HostLogTail.ts`).
4. It runs the personas at the same time for the duration. A progress line with the elapsed seconds comes every 10 seconds.
5. It stops the personas, waits for them to end, prints the metrics and writes the result.
6. It stops the host by its pid and releases the lock. This also happens after a failure or Ctrl+C.

## Isolation

- The host has its own folder under the OS temp folder (`agent-harness-stress-run<pid>-*`): data, files, trace, workspaces and projects folders. The folder is removed at the end.
- The host has its own free port and its own token. The run never reads or writes the data folder of the desktop app.
- The mock model needs no credential and makes no network call.
- Only the process the run started is stopped, by pid (and its process tree). No process is stopped by image name.

## Arguments

| Argument | Default | Meaning |
|---|---|---|
| `--sessions N` | 1 | Number of `typist` personas (one session each) |
| `--personas typist=2,spammer=1,fanout=1,answerer=1` | none | Count per persona. A row replaces the row of the same name; `--sessions` sets only `typist` |
| `--duration S` | 30 | Seconds the personas run |
| `--seed X` | 1 | Seed of all random draws (think times, picks). A persona draws from `seed:persona-id` |
| `--profile NAME` | `stress-mock-wide` | Model profile folder under `config/profiles/` |

Example: `bun run stress --sessions 8 --duration 20`.

## Personas

Each persona is a small state machine in `scripts/stress/Persona.ts`. The states are `idle`, `sending`, `following`, `acting`, `thinking` and `stopped`. A pure function (`stepPersona`) maps a state and an event to the next state and one command. The runner executes the command and feeds the result back as an event. A failure retries after a think time; a number of failures in a row (default 5) stops the persona. An event that does not fit the state is stale and changes nothing.

| Persona | One cycle |
|---|---|
| `typist` | Create a session once. Send a `chat` turn, follow it to the end, think, repeat |
| `spammer` | Send a burst of messages without waiting (the queue grows). Withdraw one random queue entry, move one, cancel the running turn, wait until the queue is empty, think |
| `fanout` | Send the `fanout` script (3 sub-agents). Watch the jobs of the session, cancel half of them, follow the parent turn to the end, think |
| `answerer` | Send a turn that asks a question. Poll `approvals.waiting` and answer any held question or approval after a random delay. The first answer has the wrong kind (it must be refused). The second answer is sent twice (the repeat must be refused or acknowledged as already held) |

Think times are in `DEFAULT_PERSONA_OPTIONS`. Calls that can race with a turn (cancel, withdraw, move, answer) may be refused by the host: that counts as `tolerated`. A failure of a call that must work, a turn that ends `failed`, or a wrong-kind answer that is not refused counts as `unexpected`.

## The run lock

Only one stress run may run at a time. The lock is the file `agent-harness-stress.lock` in the OS temp folder. It holds the pid of the owner. A waiting run prints `stress lock: waiting for pid N ...` and gives up after 120 seconds with `STALE: stress lock`. The lock of a dead owner is taken over.

## Reading the result

The last line is `stress: result <path>`. The file `result.json` there has:

- `ok`, `stale` (the step that did not end, or null) and `elapsedS`.
- `totals` and one entry per persona: `turnsCompleted`, `turnsFailed`, `turnsStale`, `sent`, `tolerated`, `unexpected`, `refusals`.
- `metrics`: per call `count`, `p50`, `p90`, `p99`, `max` (ms) and `errors`; `errorsByCode`; `hostRss`; and `hostLog` (loop lag, lease wait, git queue, slow transactions, SQL busy retries, slow requests, memory).
- `hostPid` and `hostStopped`.

Exit codes: 0 clean, 1 unexpected errors, 2 a stale step, 64 bad arguments.

## `STALE:` lines

A step that does not end prints `STALE: <step>` and the run goes on to clean up. The steps are `lock`, `host`, `health`, `personas`, `drain` and `stop`. A hard timeout (duration plus the lock timeout plus 180 seconds) prints `STALE: <step>`, stops the host, releases the lock and exits with code 2. A turn that does not end in 60 seconds prints `STALE: turn <id> of session <id> did not end ...` and counts as `turnsStale`.

## Tests

`tests/scripts/StressPersona.test.ts` holds the transition tables. `tests/scripts/StressSmoke.test.ts` runs a 1-session and an 8-session run of 8 seconds against the real host with the mock model, and checks that turns completed, that no unexpected error happened, and that the host is stopped and the lock released.

## Known limit

A run with `spammer`, `fanout` and `answerer` ran clean (0 unexpected errors), but the `answerer` found no held question: the `ask_user_question` call of its inline script did not hold the turn on the default agent, so its poll loop ended after 40 polls and the wrong-kind and double-answer checks did not run. The answer code path is therefore not yet proven against a live ask. Step x6 settles which agent or script raises a held question and approval (`ask_then_answer`, `approval_bash`).
