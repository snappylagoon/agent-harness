# PR review and merge gate: the ideas to keep

Status: Built in `packages/plugin-code-review` as steps s0 to s7 on top of slice 1 (depths, gate, waiver, memory, verification, posting planner). Not built: any real GitHub posting or network call, the reviewer agent and its prompt text. Original proposal: It picks, from [the options comparison](2026-12-17-code-review-options-comparison.md), the ideas to keep for a PR review plugin with a merge gate and depth settings. It does not change [the plan](2026-12-17-code-review-plugin-plan.md) yet: section 8 says what it would change. Numbers in section 2 are starting values taken from the sources. They are not measured on our models.

## 1. The shape

One review run has a **depth** (`quick`, `standard`, `deep`). The depth only chooses how much work the run does. The ledger, the anchoring, the finding states and the gate are the same at every depth. So a cheap run is a smaller run, not a different product.

A run makes two outputs. The **review** is the findings. The **gate** is one verdict for the PR head: `passed`, `blocked`, `error` or `waived`. The gate is a separate function. It reads the ledger and the findings. It never asks the reviewing model "should this merge?".

## 2. Depth settings

| Setting | `quick` | `standard` (default) | `deep` |
|---|---|---|---|
| Use | small PR, every push | normal PR | risky or large PR, or a label or command asks for it |
| Reviewer angles | 1 pass over the diff | correctness angles plus a conventions angle (about 4) | six angles, including removed-behavior audit, cross-file tracer and language pitfalls |
| Tools for the reviewer | none beyond the diff | read files, grep | read files, grep, callers, plus a code pack read by the program |
| Rounds | 1 | up to 2, stop when a round adds nothing | up to 3, then a sweep pass |
| Conservative filter (remove only what the diff proves wrong) | off | on | on |
| Verifier (drop only if refuted) | off | off | on, for every critical and high finding |
| Evidence pack and adversary | off | off | on, for critical and high |
| Obligation pass | off | off | on |
| Independent judge model | off | off | optional |
| Incremental review (new commits only) | on | on | on |
| Budget | token cap on, cheap | token cap on | token cap on, higher |
| Gate rules | severity and ledger only | + CI status and size | + risky paths and staleness |

Every depth has a token cap that is on by default. A review that stops at its cap says so in the ledger. Sources for the starting numbers: ocr effort 1, 2, 3 rounds and 10 files a group; pr-af depth caps 3, 6, 12 dimensions; Claude levels with 1, 4, 6 angles.

## 3. Ideas to keep, by area

IDs are for reference. "Source" is the repo that does it best. "Depth" says where it runs.

### Ledger and run

| ID | Idea | Source | Depth |
|---|---|---|---|
| K1 | Per-file coverage manifest with failure classes; one terminal state (`complete`, `partial`, `failed`, `skipped`, `cancelled`) | ocr | all (built in slice 1) |
| K2 | The file gates in a fixed order; an include rule never overrides a secret path | ocr | all (built) |
| K3 | Look ahead at the token budget before starting work; one last "grace" call that offers only the tools for filing findings | ocr | all |
| K4 | Resume by per-file fingerprint of path and diff | ocr | standard, deep |
| K5 | A `partial` review is never an approval | pr-af | all, in the gate |

### The reviewer

| ID | Idea | Source | Depth |
|---|---|---|---|
| K6 | Find the line from quoted `existing_code`, with a fallback chain; lines 0 and 0 mean "file level" | ocr | all (built) |
| K7 | Check every comment against the diff hunks before posting; a finding that cannot be placed goes to the summary, not away | pr-agent, kodus | all |
| K8 | Review angles chosen by depth (see section 2) | Claude | by depth |
| K9 | A "bug bar": discrete, actionable, would the author fix it, no guessing about intent, an empty list is valid; and a do-not-flag list (style, docstrings, unused imports, deleted code, generated code) | reviewd, pr-agent, Claude | all |
| K10 | Finding fields: `severity` (critical, high, medium, low, with written boundaries and "when torn, pick the lower"), `category`, `failure_scenario`, a `pre_existing` flag | Claude, Orca | all |
| K11 | PR text, tickets, commit messages and repo files are untrusted data, in labelled blocks | pr-af, reviewd, Orca | all |
| K12 | A conventions file is read from the base branch and may only suppress style findings, never lower severity or weaken correctness or security | Orca, Claude | standard, deep |
| K13 | Read `git log` of the PR first, and do not re-suggest what the PR already reverted | reviewd | standard, deep |
| K14 | Evidence pack built by the program (code around the finding, callers found by grep, the diff hunk), not by a model | pr-af | deep |
| K15 | Rules as data: a rule per file glob, numbered ids, one judge call per file with its rules | kodus | later; see section 7 |

### Verification

| ID | Idea | Source | Depth |
|---|---|---|---|
| K16 | Conservative filter: remove a comment only when the diff proves it wrong; some topics are never removed (memory safety, concurrency, compatibility) | ocr | standard, deep |
| K17 | Verifier with three verdicts, `confirmed`, `plausible`, `refuted`; it drops only on `refuted`; a failed verifier call keeps the finding | kodus, Claude | deep |
| K18 | Adversary, skeptical by default, given the program-built evidence; it checks every critical and high finding, with no silent cap | pr-af (fixing its 20-finding cap) | deep |
| K19 | Obligation pass: find "this relies on that elsewhere", then a separate call reads the other end and quotes both | pr-af | deep |
| K20 | A fix that is empty, identical to the old code or syntactically broken is dropped; the comment stays | kodus | standard, deep |
| K21 | Independent judge model, different from the reviewer, that groups by root cause and can never drop a critical or security finding | Orca | deep, optional |

### Memory across pushes

| ID | Idea | Source | Depth |
|---|---|---|---|
| K22 | A stable finding id from path and normalised text, so rewording or a moved line is the same finding | pr-agent | all |
| K23 | Finding states carried across pushes: active, resolved, dismissed. Resolve a finding only when the review was complete, the head changed and nothing was cut by a cap | pr-agent | all |
| K24 | Earlier findings and their outcomes go into the next prompt: repeat active ones, never raise dismissed ones again, and "not applied" does not mean "rejected" | pr-agent, kodus | all |
| K25 | Repeat check against all earlier comments on the PR before posting | kodus | standard, deep |
| K26 | A confirmed-findings block inside a run; stop when a round adds nothing; cap at 30 | ocr | standard, deep |

### The merge gate

| ID | Idea | Source | Depth |
|---|---|---|---|
| K27 | Gate is a pure function over the ledger and the findings. It is separate from severity | pr-af | all |
| K28 | Fail closed: if the gate cannot decide, the status is `error`, never `passed` | Orca | all |
| K29 | A tight bar for "blocking": build or test breakage, a reachable security flaw, data loss, a public contract break, a regression. A finding the gate cannot classify falls back to its severity | pr-af, with Orca's rule | all |
| K30 | A deterministic layer over the model: CI status, a stale head, risky paths, a changed-line cap. The model may only escalate, never relax | pr-agent | standard (CI, size), deep (all) |
| K31 | Result is a commit status on the head SHA; branch rules require the status, not the job | Orca | all |
| K32 | An override that exists: a person can waive a block with a written reason, and the waiver is recorded against that head SHA | gap in Orca | all |

### Posting

| ID | Idea | Source | Depth |
|---|---|---|---|
| K33 | One batch of inline comments with a per-comment fallback; each comment carries an id marker; read the comments back and check them | ocr, pr-agent | all |
| K34 | A sticky summary comment edited in place; never edit a comment this plugin cannot prove it wrote | pr-agent | all |
| K35 | Severity routing and a cap: low findings go to the summary; over the cap, the rest go to the summary | ocr, reviewd | all |
| K36 | Never delete and repost on a new push | reviewd (what not to do) | all |

### Cost, safety and measurement

| ID | Idea | Source | Depth |
|---|---|---|---|
| K37 | The reviewing agent never holds the posting credential; posted text is sanitised; at most 50 findings per review | Orca | all |
| K38 | An unattended review never asks for permission; the tool set and access are fixed by the binding (already the rule for reactions) | this repo | all |
| K39 | Evals before prompt tuning: paired "must flag" and "must not flag" cases, floors taken from two runs, a funnel that shows which stage lost a known bug, a scripted fake model on every PR | kodus | before any prompt change |
| K40 | A worktree per PR for deep reviews, with a detached head and a prune-and-retry | reviewd | deep |

## 4. The gate

States of one gate verdict for one head SHA:

```mermaid
stateDiagram-v2
    [*] --> Pending: review started
    Pending --> Evaluating: review is final
    Pending --> Error: review failed or cancelled
    Evaluating --> Passed: no blocking finding, ledger complete
    Evaluating --> Blocked: a blocking finding, or ledger partial with a risky path
    Evaluating --> Error: cannot decide
    Blocked --> Waived: person waives with a reason
    Error --> Pending: re-run
    Blocked --> Pending: new head SHA
    Passed --> Pending: new head SHA
    Waived --> Pending: new head SHA
```

| State | Event | Guard | Next | Side effect |
|---|---|---|---|---|
| Pending | review final | ledger state `complete` or `partial` | Evaluating | |
| Pending | review final | ledger state `failed`, `cancelled` | Error | status `error` |
| Pending | review final | ledger state `skipped` | Passed | status `success`, description says "skipped" |
| Evaluating | rules run | a finding is blocking | Blocked | status `failure` with counts |
| Evaluating | rules run | ledger `partial` and a failed file is on a risky path | Blocked | |
| Evaluating | rules run | ledger `partial`, no risky path | Passed | status text says "partial" and names the files |
| Evaluating | rules run | a rule throws | Error | status `error` |
| Blocked | waive | a person with the right, a non-empty reason | Waived | waiver stored; status `success` with "waived" |
| any | new head SHA | none | Pending | the old verdict stays on the old SHA |

Blocking inputs, in order: (1) a finding the bar marks blocking, or whose severity is at or above the threshold when the bar could not classify it; (2) failed CI status; (3) a failed file on a risky path; (4) a diff over the changed-line cap with an incomplete ledger. The model may add a block. It may not remove one.

## 5. What the gate needs from the data

| Need | Already in slice 1 | New |
|---|---|---|
| Ledger state and per-file failure | yes | |
| Finding states | yes | add `waived` for a gate waiver, kept in its own record |
| `blocking` and `blocking_reason` on a finding | no | two fields |
| `pre_existing`, `failure_scenario`, `verdict` on a finding | no | three fields; manifest version 2 |
| Stable finding id across pushes | fingerprint exists | link a finding to its earlier one (`revises`) |
| Head SHA per review | `head` exists | one gate record per (PR, head SHA) |

## 6. Not to keep

| Idea | Why not |
|---|---|
| Delete all comments and repost | loses threads and replies (reviewd) |
| Findings keyed by title | two findings with one title overwrite (pr-af) |
| A parse failure counted as zero findings | hides a failed file; use a failure class (pr-af) |
| A cap that silently leaves findings unchecked | the adversary skipped findings past 20 (pr-af) |
| Self-reported confidence as the filter | the same call grades itself (pr-agent) |
| YAML repair ladders | use a tool call with a schema (pr-agent) |
| Severity as a text tag only | a field is checkable (Orca) |
| Gate fails open on a classification error | a block must not turn into a pass by an error; use the severity fallback (pr-af) |
| Cost caps off by default | (pr-af) |
| A 4,600-line stage | (kodus) |
| BYOK, billing, 36-platform installers, a hosted dashboard | not our problem |

## 7. Later

- **Rules as data (K15).** Large. It matters when teams write their own rules. It needs a place to store rules, which is plugin data again.
- **Evals (K39).** Should start before the prompts do. Without them, depth numbers in section 2 stay guesses.
- **The independent judge (K21).** It needs a second model route. It is optional at `deep`.

## 8. What this would change in the plan

Not applied. The plan has steps cr0 to cr8. This list would add or reshape:

| Plan step | Change |
|---|---|
| cr0 to cr4 (built) | manifest version 2 with the new finding fields; a `depth` field on a review |
| cr5 (agent) | one reviewer instruction text per angle, chosen by depth; needs a benchmark report |
| cr6 (operations) | `review.filter`, `review.verify`, `review.relocate`, `review.summary`; the judge as a separate route |
| cr7 (delegate mode) | unchanged |
| cr8 (posting) | adds read-back verification, sticky summary, severity routing |
| new: gate | a pure `gate` function, a gate record per head SHA, a commit status, a waiver |
| new: evals | paired cases and a scripted model, before cr5 text is final |

## 9. Decisions to confirm

1. Are three depths right (`quick`, `standard`, `deep`), and is `standard` the default?
2. Should the gate fail closed on every error (K28), or only when the ledger is incomplete?
3. Who may waive a block (K32): any project member, or a named role?
4. Is a commit status the only gate output, or do we also need a "request changes" review event?
5. Do evals (K39) come first, before the reviewer prompts?
