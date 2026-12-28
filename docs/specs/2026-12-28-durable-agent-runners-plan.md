Status: Partly built (2026-12-28). Step 1 (the guard): docs/APP_REBUILD.md, "Running turns". Step 2 (continue after restart): docs/AGENT_SESSIONS.md. Step 3 (harness contract): docs/HARNESSES.md. Step 4 (spike): reports/2026-12-28-durable-relay-spike.md. Steps 5 and 6 are not built. Based on a source review and a partial review of Orca and T3 Code.

# Agents that keep working through a rebuild

## Goal

Rebuild or restart the desktop app while turns are running: they keep running, and the new app shows them again. This covers every harness, including the built-in loop (`agha`).

## Issues found

### Why work is lost today

| # | Issue | Where |
|---|---|---|
| 1 | The engine is in a Windows job with kill-on-close, and the job is terminated when the engine exits, so its children die with it | `src-tauri/src/managed_engine.rs` (`limits.basic.flags = 0x2000`, `monitor_exit`) |
| 2 | `app:desktop` first force-kills the app's process tree (`taskkill /T /F`). A `DesktopOnly` mode exists but is not wired | `scripts/StopStaleDesktop.ts` |
| 3 | CLIs are plain children talking over pipes that only the engine holds | `cli/Process.ts`, `acp/AcpProcess.ts`, `codex/AppServerHarness.ts` |
| 4 | The tool (MCP) server a CLI calls lives in the engine, on a random port | `agent/src/tools/Serve.ts` |
| 5 | The built-in loop, approvals and turn state run inside the engine | `plugin-agent/src/Host.ts` |
| 6 | After a restart, the previous worker's turns are closed as failed (`TurnLost`, `WorkerLost`) | `sessions/src/services/SessionRecovery.ts` |
| 7 | No CLI session is resumed: the harness is built with `cwd` and `model` only. Claude Code runs with `--no-session-persistence` unless `persist` is set | `plugin-agent/src/Host.ts`, `bindings/ClaudeCode.ts` |

### Harness support is per-CLI

| # | Issue |
|---|---|
| 8 | Three separate "find the CLI" runtimes (Claude, Codex, Antigravity). Codex and Antigravity are captured at build time and baked into the bundle, so a later install or move is not seen |
| 9 | Grok has no runtime, and the desktop engine has no `PATH`, so the probe cannot find it. Pi resolves with `Bun.which` and is likely the same |
| 10 | Model and reasoning selection is written three times (`claude/Harness.ts`, `AppServerHarness.textSettings`, `AcpHarness.textSettings`) |
| 11 | Claude on the desktop: a catalogue (`provider:model`) choice under Claude Code is silently ignored and the CLI default runs |
| 12 | Claude on the desktop: `CommandsHook.ts` is not bundled, so command deny rules turn `Bash` off |

### What is specific to Claude Code

`claude/Runtime.ts` (find it, rebuild `PATH`), `claude/Harness.ts` (`--model`, `--effort`), its installer and `claude update` in `Descriptors.ts`, its model discovery and account usage, and its plugin row. The inline terminal and the `.cmd` to `.exe` shim handling are generic.

## What Orca and T3 Code do

Paths are under `references/`. Neither review was exhaustive: Orca's reattach and resume code and T3 Code's client replay were not read.

**Orca** keeps processes alive (`orca/src/main/daemon/`):

- A detached daemon, started with `detached: true` from the user data folder, not the build folder (`launch/daemon-launched-child-spawn.ts`). On Windows it runs from a copy of the runtime outside the install folder.
- Since protocol v63 it holds chat-agent processes (`provider-relay/`) and spools their output (1 MiB in memory, 16 MiB on disk).
- Since v65 a tool relay front holds the agent's tool connections until the app is back (`tool-relay-front/`).
- A versioned protocol with capability flags, so a new app attaches to an older daemon.
- Each agent's process tree has its own kill-on-close job. Idle exit, respawn throttling and an explicit "Quit Completely".
- Its CLI hooks fail open when the app is down. We do not copy that.

**T3 Code** does not keep CLI processes alive (`t3code/apps/server/src/orchestration-v2/`):

- After a restart it continues the turn from the CLI's own session, with a prompt that says the turn was cut short and to check before repeating anything (`RestartContinuation.ts`, at most 3 in a chain).
- It does not auto-continue a stopped or archived turn, or one waiting for approval.
- A pending approval whose process died is closed, not resumed.
- Updates snapshot the database, start the new version on trial and roll back if it fails.

## Options

| Option | Survives rebuild | Covers `agha` | Cost |
|---|---|---|---|
| A. Wait for turns to finish before rebuilding | No (rebuild is delayed) | Yes | Small |
| B. Continue after restart | No (a new turn picks up) | Yes, from our own history | Medium |
| C. A relay that keeps each CLI alive and holds its tool calls | CLI yes | No | Medium to large |
| D. A runner that owns the whole turn | Yes | Yes | Large |

**Recommended: A, then B, then C.** B also covers a crashed relay and a reboot. C is proven in Orca. Decide on D only if continuing `agha` turns (B) proves not good enough.

## Design

### Continue after restart (B)

- Store each CLI's native session id and resume it. Claude Code must then run with session persistence.
- If the CLI session is missing, start a new one from our history.
- The continuation says the turn was cut short and that state-changing work must be checked before repeating.
- At most 3 in a chain within 5 minutes. None for stopped, archived or approval-blocked turns.

### Relay (C)

- **Engine**: API, UI, turn state, tools and approvals. Restarts freely.
- **Relay**: a detached process that owns the CLI pipes, spools output, and is the CLI's stable tool endpoint. It runs from its own copy outside `target/`, starts in the data folder, and puts each CLI tree in its own kill-on-close job.
- **Link**: a named pipe restricted to the user, with a token, a protocol version and capability flags.
- **One harness contract** for all CLIs: locate, environment, probe, install, update, models, turn settings, start, resume.

| State | Event | Next |
|---|---|---|
| starting | registered | attached |
| attached | engine lost | detached (CLI keeps working; new tool calls and approvals wait) |
| detached | engine reattached, spool replayed | attached |
| detached | wait or spool limit reached | stopped (B continues it later) |
| attached, detached | CLI exited | ended (kept until the engine has read it) |

Invariants: one engine attaches at a time; output carries a sequence and is applied once; recovery never closes a turn whose relay is alive; an approval is never granted because the engine is away; a tool call that was running when the engine stopped is reported as interrupted, never repeated.

## Spike results

A detached child does not escape the engine's job. Step 5 needs `BREAKAWAY_OK` on that job and a launcher that starts the relay with `CREATE_BREAKAWAY_FROM_JOB` and exits. A held tool call worked, within the MCP client's 60 s default timeout. See the report.

## Steps

Each is a vertical slice with its own tests.

1. **Guard.** The rebuild lists running turns and waits or asks. Fix issue 2.
2. **Continue after restart (B)**, including session resume (issue 7).
3. **Harness contract.** One locate/environment module read at run time (issues 8 to 12).
4. **Spike.** A detached process under the engine's kill-on-close job: does it survive the engine and `app:desktop`, or does the job need breakaway? Can it hold a tool call across an engine restart for each CLI, without the CLI timing out?
5. **Relay (C)** for CLI turns, behind a flag.
6. **Decide D** for `agha` turns, sub-agents and background jobs.

Acceptance: start a long turn on each harness, rebuild, and see it finish (C) or continue (B) with no lost or repeated events or side effects.

## Risks and open points

- A new engine must rebuild a CLI turn's state from the spool: a migration or a changed reader must still accept it, or the rebuild must wait.
- A database snapshot and rollback for failed updates is worth its own plan.
- CLI tool-call timeouts may limit how long a call can be held.
- A relay started by an older build must still be listed and stoppable in the UI.
