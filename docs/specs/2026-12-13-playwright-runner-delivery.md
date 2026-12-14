Status: Partly implemented (2026-12-14), built on dev: S1 catalogue (backend, protocol/SDK, hosted tools automation_script_create/update/get/list, editor UI), the run state union with a fenced lease reducer and table tests (tests/sessions/AutomationRunState.test.ts), grants, durable run admission with explicit runtime_unavailable rejection, artifact manifest services, and a read-only Runs tab in the app. Pending: the S0 Windows isolation gate FAILED, so managed execution stays disabled; S2-S5 and S7 (execution, real artifacts, auth state, recovery, packaging) need a passing S0 gate; automation_run_start/get/cancel/retry hosted tools are a pending gate (new tool descriptions need a benchmark report and a tests/guards/evidence-gate.json row); actual 40px/32px desktop geometry, WebView2 proof, the optional headed viewer and live proofs are pending native gates.

# Playwright runner delivery

## 1. Problem Summary

- Scope: implement [the shared runner plan](2026-12-13-playwright-runner-plan.md) with coordinated Codex slices alongside self-edit implementation.
- Preserve: native browsing, WebView2 app tests, user browser profiles and existing session/event/permission owners.
- Gate: managed script execution remains unavailable until the relevant runtime/isolation acceptance passes; no unrestricted fallback.

## 2. Current Flow Graph

```text
Agent candidate_view / WebView2 test fixtures -> existing bounded browser checks
Missing automation source catalogue / durable runs / managed isolated worker / artifacts UI
```

## 3. Expected Behaviour & Flow Graph

```text
Immutable script revision -> authorized durable run -> fenced local/server executor
-> bounded Playwright assertions/artifacts -> authorized results/replay
Cancel/crash -> stop and confirm owned execution exit -> one terminal result
```

- Canonical requirements, transition table and invariants: runner plan R1–R12.
- Existing self-edit work remains active; do not introduce a shared generic job framework to combine unrelated lifecycles.

## 4. Key Changes

| Initial owner | Scope | Contract / coordination |
| --- | --- | --- |
| Runner A: playwright-runtime | S0 runtime/package/isolation proof; verified managed execution adapter | Own runner package/worker/bootstrap and disposable native/server probes; dependency/lockfile integration coordinated with self-edit-jobs sole lockfile owner |
| Runner B: playwright-catalogue | S1 immutable script source, revision/access tests and authorized catalogue vertical slice; durable run contract next | Own automation feature types/service/new repository/protocol module; coordinate shared host/storage/EventType/catalogue registration with self-edit-jobs; no guessed worker integration |
| Coordinator | Review S0/S1 and assign S2–S7 run/artifact/UI slices | Resolve shared-file ownership, combine reviewed commits and keep docs/limits truthful |

## 5. Implementation Steps

- [x] Start runtime proof and catalogue implementation in isolated worktrees.
- [x] Confirm package/browser/runtime baseline from current authoritative sources; install only into task-owned resources during proofs.
- [x] Review exact contracts and S0 platform evidence before wiring run execution tools. (S0 failed on Windows; execution tools stay unwired.)
- [ ] Implement start/claim/cancel/finalize through the shared session/API/SDK path and verified worker.
- [ ] Implement artifacts/results, granted auth state, recovery/quotas and shared editor through successive reviewed slices.
- [ ] Prove packaging/bootstrap and opt-in release per supported platform; report unsupported/unproven capabilities explicitly.
- [ ] Tests: focused transitions, authorization, revision/idempotency, actual sandbox/process cancellation, artifacts, reconnect and real UI geometry; supported Bun default output with bounded progress/log runner; no concurrent full test suites.
- [ ] Integration: relevant types/build/guards/docs; no real user accounts, live credentials, production shell CDP or user profile reuse during acceptance.
