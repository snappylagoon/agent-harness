# Durable relay spike (plan step 4), 2026-12-28

Code: `spikes/durable-relay/` (throwaway). Windows 11, Bun 1.4.5, MCP SDK 1.32.2. Own PowerShell job object, own pids only.

## Q1. Detached child under a KILL_ON_JOB_CLOSE job (0x2000)
Parent (Bun) is in the job; the harness then closes the job handle, or runs `taskkill /T /F` on the parent.

| Job limit flags | Spawn | Kill | Child survived |
|---|---|---|---|
| 0x2000 | `Bun.spawn detached` | job close | **No** |
| 0x2000 | `Bun.spawn` attached | job close | No |
| 0x2000 | `Bun.spawn detached` | taskkill /T /F | No |
| none | `Bun.spawn detached` | none | yes (control) |
| none | `Bun.spawn detached` | taskkill /T /F | No (the /T tree walk kills it) |
| 0x2000 | CreateProcess `CREATE_BREAKAWAY_FROM_JOB` | any | spawn fails, error 5 (denied) |
| 0x2800 (+BREAKAWAY_OK 0x800) | CreateProcess with breakaway flag | job close | **Yes** |
| 0x2800 | same | taskkill /T /F | No (parent still holds a parent link) |
| 0x2800 | breakaway launcher that starts the child and exits | job close, taskkill /T /F | **Yes**, both |
| 0x3000 (SILENT_BREAKAWAY 0x1000) | plain spawn, no flag | job close | **Yes** |
| 0x3000 | plain spawn | taskkill /T /F | No |

**Answer: no, not as is.** Detached is not enough: the child stays in the job and dies on close. Breakaway is needed, and the engine's job as built (0x2000 only) forbids it. `managed_engine.rs` must also set `JOB_OBJECT_LIMIT_BREAKAWAY_OK` (0x800) or `SILENT_BREAKAWAY_OK` (0x1000), and the engine must pass `CREATE_BREAKAWAY_FROM_JOB` (Bun.spawn cannot; use `bun:ffi` CreateProcessW or a tiny helper). `taskkill /T` walks parent-pid links, so the relay must be started through a short-lived launcher that exits (orphaned: no link to follow). With that, it survives both job close and `taskkill /T /F`. Unproven: the real engine job (its Tauri/Rust parent job, nested jobs on Windows 8+) and Windows variations in `StopStaleDesktop.ts`; I did not touch them.

## Q2. Holding an MCP tool call across a server restart
Setup: front process on a stable port, forwards POSTs to `startServing()` (Serve.ts); the front holds requests while the backend is down and swaps in the new port and bearer token.
- New call during a 6 s gap: **held, then succeeded** (6.2 s). **Yes.**
- Call in flight when the backend dies: connection drops; the front answers an `isError` result "interrupted, not repeated". That fits the plan's invariant; never replay.
- SDK client default `callTool` timeout is **60 s** (`DEFAULT_REQUEST_TIMEOUT_MSEC`): a 75 s hold failed at 60.0 s with -32001. With `timeout: 120000` the same hold succeeded at 75 s. Progress notifications only extend it if `resetTimeoutOnProgress` is set. Serve.ts uses plain JSON responses (no SSE), so no progress is possible today.
- Real CLIs (documentation and config only, no model run; claude 2.1.358, codex 0.180.0 are installed): Claude Code documents `MCP_TOOL_TIMEOUT` (ms) and `MCP_TIMEOUT` (startup); Codex documents per-server `tool_timeout_sec` (default 60) and `startup_timeout_sec` in `config.toml`. Both are settable per run, so the engine can raise them. **Unproven** that the CLIs behave like the SDK (not measured, and I did not confirm the names against the installed builds).

## Q3. Recommendations only
- **Link**: a named pipe `\.\pipe\agha-relay-<user-sid>-<rand>` created with an explicit DACL for the current user SID only and `PIPE_REJECT_REMOTE_CLIENTS`; first-instance flag to stop squatting; check the client SID on connect; plus the token and protocol version in the hello. If TCP is needed (the CLI's MCP URL must be HTTP), bind `127.0.0.1` port 0, require a bearer token (as Serve.ts) and compare in constant time; the pipe's ACL is the stronger boundary. Store token files under the user's data folder with user-only ACL.
- **Spool**: per CLI, a append-only file of frames `{seq u64, ts, stream, bytes}`, with a small in-memory tail. The engine attaches with `lastSeq`; the relay replays `seq > lastSeq`, then goes live; the engine applies only `seq == last+1` and acks. Truncate acked data; on cap overflow, mark the gap explicitly (`dropped_from..to`) and move to `stopped`. Persist the engine's ack with the same transaction as the events it applied, so replay is once-only.

## Recommended changes to the plan
1. Step 4 result: add "Engine job needs `BREAKAWAY_OK` (0x800); relay is started by a launcher that exits, with `CREATE_BREAKAWAY_FROM_JOB`; per-CLI job inside the relay." Make that a step 5 prerequisite in `managed_engine.rs`.
2. Fix issue 2 must cover `taskkill /T`: use `DesktopOnly`, and rely on the launcher orphaning, not on the job.
3. The tool front must be the CLI's stable MCP URL with its own token; the engine's endpoint changes behind it. Raise the CLI tool timeout (`MCP_TOOL_TIMEOUT`, `tool_timeout_sec`) and bound the hold to it; after that, return a tool error and let B continue.
4. In-flight tool calls: answer "interrupted", never replay (measured).
5. Verify real CLI timeouts with one scripted, no-model MCP client run before step 5.
