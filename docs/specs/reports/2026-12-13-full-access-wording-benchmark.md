Status: synthetic baseline recorded before permission-text edits; runtime and wording corrections follow in a separate commit.

# Full access permission wording and bare delegation

Base: `a488a3d0bca8b9e7e5eae1ee4bf27f70a0a91036`.

The session-host runtime fix authorizes Full access child writes, but generated project/folder notes and file/edit/bash descriptions still tell the model that writes always ask. A deterministic benchmark records that mismatch before changing those guarded texts. It also reproduces a separate missing effective grant on bare in-memory delegation.

## Method

Run `python scripts/spikes/browser-native-gate/Bounded.py permission-wording-baseline 60 bun scripts/bench/PermissionWording.ts`. The benchmark uses `tests/support/PermissionWording.ts` to render five stable synthetic text fixtures: Linux bash, file creation, file editing, a project with an ask-access linked folder, and file/shell folder notes containing ask/full folders plus the empty-list variant. No real project, session, provider or credential is read. It measures the presence of the unconditional ask phrases and hashes the exact generated strings.

Five fresh in-memory parent/child agent pairs use scripted generators and the real builtin file writer in disposable temporary directories. The parent refuses any approval; success means exact `written` content exists, not merely that the call returned without a dialog. Each case prints elapsed progress, and the runner imposes a 60-second timeout with owned-process cleanup. The baseline finished in 334 ms of benchmark time, with no stale step.

## Baseline

All five text producers contain unconditional ask wording:

| Producer | SHA-256 before changes |
|---|---|
| bash_description | `7ec259695b3ef4e11bb0b92d090400ae94de7b080502755463298bc2407a3246` |
| write_file_description | `a1e1e5808f0b56b620a7f7badf486a4d290e3f2b1636e1dfb876c6548a6bd897` |
| edit_file_description | `47dea69a7b9f49665c8dc445728247243cc48078cd142f87e2233cef73c4f42d` |
| note_project | `633def1fbe19cd16c1b181d2d182c3c1d7c6cbcbdf04001d97555e1c7983ed09` |
| note_folders | `013fb4f155e61f2f38b8fedbb57e47b9bdeb8cbb286d0249e5f428e6ffcdcc11` |

| Bare delegate grant | Approval count | Actual write | Expected |
|---|---:|---|---|
| Full access parent, default child | 1 | absent | 0 asks, written |
| Manual parent, default child | 1 | absent | unchanged |
| Manual parent, Full access child | 0 | written | parent cap: ask, absent |
| Full access parent, Manual turn request | 1 | absent | unchanged |
| Full access parent with explicit write deny, Full access child | 0 | written | deny inherited: absent |

Only two of five behavior expectations match. `AiDelegateRuntime.execute` forwards caller, approver, instructions and budget into a bare child request, but no effective parent permissions. The same defect both loses a Full access grant and loses parent denials when the child's own grant is wider. Session-host delegation was corrected in the preceding milestone and is not the owner of this bare path.

## Proposed bounded correction

Replace the unconditional approval sentences with concise wording that assigns approval to active permissions, explicit rules and safety guards. Project/folder notes should describe their paths and folder access without promising that fallback ask/full rules override the active run. Keep note signatures unchanged, the existing explicit read-only reference instruction, task-worktree guidance, main-checkout blocks and secret/plugin gates.

Carry the existing effective permission object from the graph/harness invocation owner to the bare delegate runtime, then use the existing inherited-grant function and copied agent defaults. Model arguments cannot supply this host context. Do not introduce a bypass flag, change session resumption architecture or grant unrelated operations.

After the report commit, update the existing bash evidence row and append file/edit/project/folder evidence rows using these stable generated fixtures. Add focused regression cases for mode-neutral generated text and real authorized/denied bare writes, and rerun the synthetic benchmark plus affected types, guards and docs.

## Limits

This is deterministic generated-text and actual-tool evidence. It does not measure live-model compliance, conversational hesitation, latency or token cost. Shell behavior remains subject to the existing cwd/text guards, not an OS filesystem sandbox. Session-host and bare-delegate tests establish runtime decisions; no production session, credentials, main branch or desktop process is modified.
