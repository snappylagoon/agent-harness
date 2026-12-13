# Self-editing core: edit, prove in a candidate, promote

Status: S1 built (docs/SELF_EDIT.md). S2 built (S2.12: consumers dedupe by event id); the Rust parts (sidecar-restart emit, shell scope, updater commands) are not compiled here and are unverified. S3 built (G64 calibrated: 5 of 5 live runs passed); the T2 and T4 live gates are pending (docs/SELF_EDIT.md, "Pending live gates"). Written 2026-12-11 from four read-only investigations (plugin loop, candidate instance, refresh and handover, safety and promotion). Builds on [SELF_EDITING_AND_TRACES.md](SELF_EDITING_AND_TRACES.md) (plugins) and [EVENT_BUS_PLAN.md](EVENT_BUS_PLAN.md) (resume cursors).

## 1. Goal

Agent-harness edits its **own core** (engine, packages, app) in its own repo, boots the result as a **candidate**, reads the candidate's logs, and, once proven, **replaces the running version** without losing the user's session. Plugins already do this; core does not.

## 2. Flow

```mermaid
flowchart TD
    A[User asks for a change] --> B[Agent works in worktree self/slug]
    B --> C{Targeted gates<br/>typecheck, guards, docs, area tests}
    C -- fail --> B
    C -- pass --> D[Boot candidate<br/>own port, data dir, db, log]
    D --> E[Golden + webview2 on Haiku<br/>against the candidate]
    E --> F[Read candidate logs<br/>errors, cost, journal]
    F -- problems --> B
    F -- clean --> G[Proof bundle<br/>sha, gates, logs, diff, cost]
    G --> H{Diff touches<br/>protected paths?}
    H -- yes --> I[User approves]
    H -- no --> J{Auto policy on?}
    J -- yes --> K
    J -- no --> I
    I -- no --> B
    I -- yes --> K[Supervisor: tag old sha, copy db]
    K --> L[Drain old engine<br/>host.drain]
    L --> M[Start new engine<br/>versioned binary]
    M --> N{healthz + build id<br/>+ first RPC ok?}
    N -- yes --> O[Client rebinds, resumes from cursor]
    N -- no --> P[Rollback: old binary, restore db if flagged]
    P --> Q[Notify user, keep candidate logs]
    O --> R[Done: new version live]
```

## 3. Reload tiers

| Tier | Changes | Mechanism | State |
|---|---|---|---|
| T0 | engine plugins | `Reloader` hot swap | exists |
| T1 | UI plugins | `ui.watch` push, `module.hash` | exists |
| T2 | app frontend | dev: Vite HMR; built: sidecar serves a new web bundle | missing |
| T3 | engine | drain, restart, client rebind | missing |
| T4 | desktop shell | Tauri updater | built, unverified |

## 4. Rules

- The agent never writes in the main checkout or the running install; only in `agent-harness-worktrees/<slug>` on `self/<slug>`.
- The supervisor, not the agent, merges, swaps and rolls back.
- Never the full suite; targeted tests, each with a timeout (AGENTS.md).
- Live runs use Haiku (`bedrock-eu:eu.anthropic.claude-haiku-5-5`), credentials from the ambient env only.
- Protected paths always need the user: the pty and terminal code (`packages/host/src/terminals/`, the host and API `Terminals.ts`, `Origin.ts`; a terminal is a shell), `Scopes.ts` (it declares `terminals:run`),  `Permissions.ts`, `BuiltinHooks.ts`, `FilePaths.ts`, `ShellRisk.ts`, `tests/guards/**`, golden manifests, `scripts/Golden.ts`, `config/agents/**`, `.github/**`, auth, secrets, sidecar launch code.
- No new dependency; web and Bun standards only.
- Never overwrite a running exe (Windows lock): versioned paths.

## 5. Phases and action items

### S1 Candidate tools and guard protection (unlocks everything)

- [x] S1.1 `process_start` tool: long-lived named process, survives the call, returns handle `{id, pid, logFile}`; `process_stop`, `process_list`, `process_status`.
- [x] S1.2 Stop path: close stdin first, wait, then kill the tree; clean up on session end; name `agent-harness-candidate-<id>`.
- [x] S1.3 `log_read` tool: tail, filter by level and time, paged; limited to candidate log files and granted roots.
- [x] S1.4 Build id: git sha + dirty flag in `SERVER_VERSION`, `/healthz`, `meta.info` (build-time constant, not hand-kept).
- [x] S1.5 `candidate_start` tool on top of S1.1: free port, temp data dir, `AGENT_HARNESS_LOG_FILE`, launch token and master key passed via a file or inline (the shell scrubber drops secret-looking env), own `STORAGE_URL`, own working dir; waits for the `listening` line and `/healthz`; checks build id equals the worktree sha.
- [x] S1.6 `candidate_stop`, `candidate_status`, `candidate_logs` (thin wrappers).
- [x] S1.7 Authenticated non-GET client for the candidate (`candidate_call` method + params), scoped to candidate handles only.
- [x] S1.8 `protected_paths` hook: refuse (or ask, in every mode) writes to the section 4 list, from any tool including `bash`; test per path.
- [x] S1.9 `builder` (or a new `core_builder` agent): `deny_commands` for `git push`, force flags, `rm -rf` outside the worktree; granted root = its worktree only; main checkout refused.
- [x] S1.10 Skill `agha-edit-core`: the loop of section 2 up to the proof bundle.
- [x] S1.11 Golden test: agent edits a trivial core string in a worktree, boots a candidate, sees the change through `candidate_call`, reads the log.
- [x] S1.12 Docs page `docs/SELF_EDIT.md`; guard exceptions only shrink.

### S2 Handover: drain, rebind, restart, swap, rollback

- [x] S2.1 `host.drain` (`admin:operator`): reject new turns with `shutting_down`; wait for turns to end or reach `waiting`; cancel the rest after a timeout via `turn.cancelled`; cancel or wait for delegates and jobs.
- [x] S2.2 Publish `host.restarting` on the bus before stop.
- [x] S2.3 On start: sweep with `idleSeconds: 0` for the old `workerId`; set `loops.recovery.workerGone` so the old process's jobs become `lost` immediately.
- [x] S2.4 Client rebinding: `Connection` takes a swappable endpoint `{url, token}`; the SDK reconnect loop reads it each attempt; tests with a changed port and token.
- [x] S2.5 App: on `host.restarting` or socket close with a pending swap, wait for a new endpoint; `useBusInvalidation` resumes with `after`; `reconnected`/`gap` invalidate all.
- [x] S2.6 `SidecarManager`: restart path, respawn, `ready -> failed` becomes `restarting` when a swap is pending; longer `listenTimeoutMs` (antivirus rescan).
- [x] S2.7 Versioned binary path `binaries/agent-harness-api-<sha>`; keep the previous as `.prev`.
- [x] S2.8 Preflight `--check`: open a copy of the db, run `addMissingColumns`, report schema changes; flag anything the old build cannot tolerate.
- [x] S2.9 Schema version table; refuse a downgrade that loses columns the old build needs.
- [x] S2.10 Supervisor (outside the running instance): tag `pre-promote-<n>`, copy db + WAL, drain, stop, start new, health check, rebind, or rollback.
- [x] S2.11 Rollback: health timeout or failed first RPC restores the old binary; restore the db only if S2.8 flagged it; notify the user.
- [x] S2.12 Make consumers and webhook/notification side effects idempotent by event `id` (at-least-once on handover).
- [x] S2.13 Tests: swap with an idle session (cursor continues); swap with a running turn (drained); failed health check rolls back; crash mid-swap recovers.
- [x] S2.14 Docs: handover protocol into `docs/SELF_EDIT.md`, update `docs/EVENT_BUS.md` and `docs/APP.md`.

### S3 Proof, policy, T2 and T4

- [x] S3.1 Changed-path to golden-id map; `golden --only=<ids>` from the diff; never the full suite.
- [x] S3.2 Proof bundle: sha, gate reports, golden `report.md`, webview2 results, candidate log summary (error count), cost, diff stat, protected files touched.
- [x] S3.3 Log reviewer step: fail on `error` lines or a journal verifier problem (G51 pattern).
- [x] S3.4 Approval policy file (`config/self-edit.policy.yaml`): protected paths, auto-approve rules, cost cap (`--max-usd`); the policy file is itself protected.
- [x] S3.5 Approval as a card and a notification (event bus); the user's answer is recorded in the proof bundle.
- [x] S3.6 Lock: one promotion at a time (golden lock `work/golden/.lock`, no concurrent full suites).
- [x] S3.7 T2: sidecar serves the app web bundle from a versioned folder; page reload swaps it; fallback to the bundled one. (Built; remote IPC capability, a real reload on Windows and the vite `base` are pending gates, docs/SELF_EDIT.md.)
- [x] S3.8 T4: Tauri updater plugin config, signed bundle, same supervisor flow; user-gated.
- [x] S3.9 Agent-side verification: screenshot/DOM/console read-back tool for the candidate app (CDP), so UI changes are seen by the agent, not only by test scripts.
- [x] S3.10 Calibrate live golden thresholds; blocking only after calibration. (Procedure: docs/GOLDEN.md, "Calibrating the self-edit tests". G64 calibrated 2026-12-11: 5 of 5 runs passed on Haiku, 73 to 90 s each, flake rate 0.0%.)
- [x] S3.11 Drop the "tell the person to refresh" wording from the plugin tools (the push exists).

## 6. Done when

1. The agent changes a core string in a worktree, boots a candidate, proves it and reads its logs, with no change to the live install.
2. A candidate cannot touch the live data dir, port or exe.
3. An edit to any protected path is refused or asked in every permission mode, including through `bash`.
4. A promotion with an idle session keeps the session and resumes the cursor on the new engine.
5. A promotion with a running turn drains it first; no `running` row is left stale.
6. A broken candidate (failed health or RPC) rolls back to the old binary, automatically, and tells the user.
7. A proof bundle exists for every promotion and names sha, gates, logs, cost and approver.
8. The full suite is never run by the loop.

## 7. Risks

| Risk | Answer |
|---|---|
| Agent edits its own guards, scopes or policy | S1.8 hook, S3.4 policy is protected, user approval |
| `bash` is not a sandbox | S1.9 `deny_commands`, worktree-only root; known limit, stated in docs |
| Running exe locked on Windows | S2.7 versioned paths, S2.10 supervisor outside the instance |
| Noisy live proofs | S3.10 calibrate; structure-based assertions |
| Schema change breaks rollback | S2.8 preflight, S2.9 version table, db copy |
| Jobs and delegates lost on swap | S2.1 drain first, S2.3 mark lost at once; durable jobs stay out of scope |
| Cost of live runs | `--max-usd`, Haiku only, one run at a time |

## 8. Out of scope

Durable background jobs across restarts, multi-machine rollout, running two engines on one database.
