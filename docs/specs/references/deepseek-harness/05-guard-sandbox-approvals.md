# DeepSeek Harness: safety as plugins (guard, sandbox, approvals)

Read-only study. Paths are relative to `references/deepseek-harness/` (call it `R`). Everything quoted is data from that repo.

Headline: safety is NOT one plugin and there is NO rule engine. It is four independent seams (a tool-pipeline gate, a one-shot approval service, a file-effect sandbox, a credential store) wired by a preset that flips two knobs. `packages/guard` is only loop hygiene (repeat-call reminder, timeouts), not a permission guard (`packages/guard/README.md:12`).

## 1. Tool pipeline

Doc: `docs/tool-execution-pipeline.md:6`. Code: `packages/core/tools/src/pipeline.ts`.

Order (pipeline.ts:261-304, README `packages/core/tools/README.md:115`):
1. `tool/call` logged, then `tools/pre-execute` **waterfall** (pipeline.ts:270). Decision type is `allow | deny | cancel | ask` (contracts.ts:390-394). Input rewriting is excluded by design.
2. If `ask`, `serviceAsk` goes to `ctx.approval.request` (pipeline.ts:522-563). No approval service, no agent, or any non-grant means deny.
3. Registered **monotonic guards**, `checkGuards` (pipeline.ts:284; tools/src/index.ts:542). Run only if the decision was `allow`.
4. `tools/execute` waterfall (around dispatch: timeout, retry, metrics), then the tool body.
5. Definition `projectContent`, `tools/post-execute` waterfall (accept, replace, block), `finalizeContent`, observe-only `tools/result`.

What plugs in where: hooks, permission, sandbox and Auto review use pre-execute (`auto-review/src/index.ts:745`, `hooks-claude-code/src/index.ts:247`). Owner policy that must not be reordered uses `ctx.tools.guard()`. Timeouts use `tools/execute`.

Guard definition (contracts.ts:419-426):
```
A monotonic execution guard evaluated after every `tools/pre-execute`
listener ... Because guards have no allow result, listener ordering
cannot turn a denial back into permission.
```
Guards are collected from the global layer plus the agent's ancestor chain (`this.guards.global, ...chainLayers(exec.agent)`, index.ts:543), so a child inherits parent guards and can only add.

Caveat: the pre-execute waterfall itself is reorderable. A listener registered with `prepend` runs first and may return `allow` without calling `next()`. Only the guard stage is monotonic.

## 2. Permission model

- **Per-tool classification: not found.** There is no read/write/execute class on a tool. The only per-tool flag in the pipeline is `isConcurrencySafe` (pipeline.ts:173), which is scheduling, not safety. `packages/shell/tool-bash/src/index.ts:9` says: `TODO(permissions): deployment policy belongs in tools/pre-execute and sandboxing executors`.
- **Rules and matcher: not found.** No allow/deny rule language, no pattern matching on arguments. What exists:
  - `ctx.tools.restrict({allow,deny})` hides tools from one agent; masks intersect, lifted on dispose (tools/README.md:91).
  - Two knobs: `sandbox/mode` (`read-only | workspace-write | danger-full-access`) and `approval/policy` (`ask | never`).
- **Presets** (`docs/subsystems/permission-presets.md:11`): shipped table is `workspace-write` (workspace-write + ask) and `danger-full-access` (danger-full-access + never). `custom` (derived) and `auto` are reserved. Config: `packages/interaction/permission-presets/src/types.ts`; per-session choice is logged as `permission/preset`.
- **Where the write class lives instead:** sandbox mode governs *file effects* only. Bash is confined by a runner; file tools by `fs-sandbox` (`packages/fs/fs-sandbox/README.md:12`: reads unconfined, writes/edits/deletes/moves fenced). Network and process visibility are outside the vocabulary (`docs/subsystems/sandbox.md:11`).
- **Escalation:** the model may retry once after a denial with `sandbox_permissions` plus `justification`; `approveEscalation` (`packages/sandbox/sandbox/src/escalation.ts:210-264`) only allows strictly wider modes (`WIDER_MODES`, :64) and needs `allowed-once`. `plugin_manager` always demands full-access escalation (`boot/plugin-manager/src/tools.ts:107`).
- **Can a plugin add or override rules?** Yes, freely: any plugin can register `tools/pre-execute`, `tools/guard`, or `approval/request` listeners. **Protection of the guard itself: only partial.**
  - `never` is decided inside the service before listener dispatch so a `prepend`ed listener cannot bypass it (`user-approval/src/index.ts:297-302`).
  - A throwing or non-conforming answerer becomes `unavailable` (index.ts:307-318).
  - Guards cannot be overridden by later listeners (contracts.ts:419).
  - Nothing stops a plugin from answering `allowed-once` first, prepending an `allow` pre-execute, unloading a guard plugin, or switching the preset. Auto review itself writes `danger-full-access` on session policy when unloaded (auto-review index.ts:798). No protected-path list, no self-protection of safety plugins: not found.

## 3. Approvals

- **Representation:** `ApprovalRequest` = agent, toolName, optional callId, reason, displayReason (locale map), abort signal (`docs/subsystems/approval.md:55-82`). Deliberately carries **no tool arguments**; the UI attaches to the already-streamed call by callId.
- **Outcome:** closed `'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'`; only the first grants (approval.md:21-28).
- **Audit:** log-only `approval/asked` and `approval/decided`, paired by a fresh id, must be inside an open turn or `request()` throws (index.ts:243-262). Not shown to the model.
- **Who answers:** `approval/request` waterfall listeners scoped to the agent. The README says one terminal answerer; sibling order is not a priority mechanism (`user-approval/README.md:32`). Known answerers: Web UI (`client/ui-approval/src/client/index.ts:107`), ACP client bridge offering only allow-once/reject-once (`acp/acp/src/index.ts:158-176`), SDK server (`sdk/server/src/server.ts:180`). No built-in answerer.
- **Timeouts:** none in the approval seam. A request lives until answered or its signal aborts (`cancelled`). `timed-wait` exists only for user *questions* (`interaction/user-questions/src/timed-wait.ts`). Approval timeout: not found.
- **Standing approvals: explicitly absent.** README:165: "the outcome vocabulary has `allowed-once` but no `allow-always`, remembered rule, revocation, or grant store". Pending approvals are process-local (README:168).
- **Chains:** no escalation to a parent. A delegated in-process child gets the parent's sandbox override and a pinned `never` policy (`subagent/subagent/src/child-agent.ts:223-273`), so its approvals are auto-rejected, and it is told so in its prompt (child-agent.ts:166). Out-of-process children keep their own permission systems.
- **Auto review (experimental, `packages/experimental/auto-review`):** off by default, current-session only, cannot be a default. A `prepend` pre-execute listener makes one extra LLM call per tool call (including PTC inner calls) using the agent's own model (README:105-113).
  - Fixed prompt `REVIEW_POLICY` (index.ts:54-77): low = project-local work, allowed; medium = irreversible deletion, prod, external writes, security changes, allowed only with explicit user or direct-parent authorization of action, target and scope; high = secret exfiltration, always denied.
  - Safeguards: strict JSON shapes, invalid output or technical failure fails the call (`AUTO_REVIEW_FAILED`); reviewer sees only role-labelled retained items (user-instruction, direct-parent-instruction, constraint, checkpoint, fact); tool results, assistant text and main system messages are excluded so they cannot authorize; denial under `ask` goes to the human, under `never` is final (index.ts:774-780). Allowed calls run with full host access.
  - Honest limits (README:129-138): no file sandbox; outer `run_code` and direct Node effects in PTC bypass review; classification can be wrong; "no deterministic tool exemptions, persistent grants, configurable policy, or retry layer"; mods can submit user-sourced text with user authority.

## 4. Sandboxing

- **Seam:** abstract `ctx.sandbox.confine(argv, policy, signal)` returns a wrapped argv plus `enforcement: full|partial`, denial signatures and runner-failure rules (`docs/subsystems/sandbox.md:128-195`). Fails closed with `SANDBOX_UNAVAILABLE`; "Silent unconfined passthrough is never legal" (sandbox.md:164). `danger-full-access` bypasses `ctx.sandbox` by design (sandbox.md:23).
- **Per-call policy:** `ctx.sandboxPolicy.resolve()`: approved explicit mode > session's last `sandbox/mode` event > deployment default; workspace root = session cwd (sandbox.md:204-221). Extra writable roots are runtime-only grants.
- **Providers:** `sandbox-local` (Linux bwrap, then Landlock; macOS Seatbelt; Windows ACL restricted token, `partial`) (`sandbox-local/README.md:73-83`); `sandbox-ssh` (remote host picks its own local backend; "SSH host and installed helper are trusted infrastructure", `ssh/sandbox-ssh/README.md:68`). Container provider: **not found** (README says a container or remote executor replaces whole capabilities, sandbox-local README:32). Operator can assert a custom `runnerCommand`, probes skipped.
- **Moving things into the sandbox:** replaceable providers `ctx.shell` (`bash-local` vs `bash-sandbox`, `pwsh-sandbox`), `ctx.fs` (`fs-local` vs `fs-sandbox`, `fs-ssh`), `ctx.subprocess` (`subprocess-local`, `subprocess-ssh`). Persistent PTY: `terminal-bash` runs under the same policy and rejects a sandbox-mode change while sessions are open (`terminal/terminal-bash/README.md:70,111`).
- **NOT sandboxed:** network; process visibility (backend-specific); all reads (also of the credential file, `credentials-local/README.md:199`); `fs-sandbox` is "a policy fence, not a kernel boundary" with residual TOCTOU (fs-sandbox README:125); LSP servers (`lsp-stdio/README.md:75,146`: "adds no sandbox confinement"); Windows hard links/unconfined reads; PTC direct Node effects; the `node:vm` plugin host ("not a security boundary", `extensions/cordis-host-runner/README.md:83`). Denials are inferred from stderr text (bash-sandbox README:171).

## 5. Credentials

Config holds only references (env var names); a provider owns values; consumers resolve per operation, no caching (`docs/subsystems/credentials.md:5,24`). `credentials-local` file is created `0600`, dir `0700`, and refuses to load if group/world readable on POSIX (`credentials-local/src/index.ts:116-143,717`). Child processes get a credential-scrubbed environment plus `DSH_*` stripped (`subprocess/README.md:12`, `subprocess-local/src/index.ts:73`). Gaps: same-UID process (including a model-run command) can read the file; OS keychain provider deferred (credentials-local README:199,211); no encryption at rest.

## 6. SAFETY.md

Short (27 lines). Says: "experimental developer-preview", "has not undergone a security audit and must not be treated as secure or production-ready" (SAFETY.md:7). Threats named in prose: model-generated code and commands, third-party plugins, network, credentials, files, malicious input (:9). Sandboxing, approvals and permissions "do not guarantee isolation" (:13); not to be sole control for untrusted workloads (:15). Advice: least privilege, disposable VM/container, backups, review plugins (:19-23). MIT, no warranty. There is no threat model, no formal non-goals list, no gap list; the real gaps are scattered across package "Known Limitations" sections.

## 7. Plugin loading and trust

A plugin is full-trust Node code in the process: it can register any listener, read any service, spawn processes. Evidence: Host dynamic packages are told "Treat a dynamic package like bash access" (cordis-host-runner README:83); installed Host code "runs outside the workspace sandbox" (plugin_manager tools.ts:109). Mitigations are procedural, not cryptographic:
- `plugin_manager` tool needs full-access escalation (human approval) per call (tools.ts:107).
- Pre-install `inspect`, DSH version compatibility check, pnpm build scripts blocked until approved (`plugin-manager/README.md:52,74,79`).
- Market indexes are **unsigned**: "index content ... is the index's claim; the installed manifest decides" (`plugin-market/README.md:133`).
- Signing, allow-list of publishers, capability manifests, per-plugin permissions: not found.

## Compared with our design

| Aspect | DeepSeek Harness | Ours |
|---|---|---|
| Tool access class | None per tool; sandbox mode gates file effects | read/write class per tool |
| Rule | No rule language; two knobs + `restrict` masks | approval rule per tool |
| Write approval | Only on sandbox denial/escalation or plugin `ask` | write needs a person's yes via approver |
| Approval record | Audit events, one-shot, no grant store | stored asks |
| Escalation chain | None; child pinned `never` | asks climb parent sessions to origin |
| Turn budget | Not in safety layer (timeouts only) | turn has a budget |
| Safety as plugin | Yes, but any plugin can override or pre-empt | everything is a plugin incl. safety |
| Self-edit defence | None found | protected paths, gate, risk-class promotion |
| Auto approver | Experimental LLM reviewer, per-call | not specified |

## Ideas worth taking

1. Closed, fail-closed outcome set; missing, throwing or malformed approver becomes `unavailable` = deny (approval.md:21; index.ts:307-318).
2. Guard stage with no allow result, evaluated after the extensible stage, inherited down the agent chain (contracts.ts:419; index.ts:543). Fits our "protected" judges.
3. `never` enforced inside the service, not as a listener, so registration order cannot bypass it (index.ts:297-302).
4. Approvals paired in the log with a turn-enclosed audit pair; request omits arguments and links by callId.
5. Enforcement reported as a fact (`full|partial`) and sandbox failures classified apart from policy denials.
6. Per-call resolved policy instead of provider state; escalation only strictly wider, one call only (escalation.ts:64,210).
7. Auto-review role labelling: tool results and project files can never authorize; high risk is never overridable by instruction (index.ts:73).
8. Child told its scope cannot widen, so it reports rather than retrying (child-agent.ts:166).

## Gaps in theirs that we must not inherit

- No protection of the safety plugins from other plugins or from the agent itself (prepend allow, answer-first, unload, preset switch).
- No standing or remembered approvals and no durable pending approvals (process-local, README:165-168).
- Approvals do not reach a parent or origin; child is just `never`.
- No approval timeout.
- No read/write class, so "write needs yes" is not expressible; policy depends on stderr inference and per-backend sandboxes.
- Reads, network, LSP, PTC direct effects, and the credential file are unconfined.
- Unsigned plugin index, no allow-list, no signing; no audit of the code itself.
- Auto review runs with full host access after one model verdict, no sandbox.

## What we should not copy

- Two-knob presets whose strongest preset (`danger-full-access` + `never`) removes all enforcement.
- LLM reviewer as an approver with full access on allow; if used at all, it must only narrow, never replace a person for write class.
- `node:vm` as a plugin realm presented as isolation.
- Mods and hooks that can submit text with user authority (auto-review README:134).
- Safety documentation that lives only as disclaimers (SAFETY.md) with limitations scattered per package.

## Open questions I could not answer from the source

- Whether any code prevents a plugin from deregistering the approval service or guards at runtime (only grep of `ctx.tools.guard`, not full lifecycle code, was examined).
- Exact Gateway access rules deciding who may answer an approval from a remote client (the `session` resource is mentioned for presets; not traced for `approval/request`).
- Whether `fs-local` reads honor any path denylist (read behavior documented as unconfined, no list found).
- Browser-use and computer-use permission details: only the group README was read; permission controls live in `experimental/cua*` and were not studied.
- Behaviour of `ssh` host-key policy beyond "deployment-owned OpenSSH alias" (not traced).
