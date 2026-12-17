# Code review options: comparison

Status: Investigation (read only). Six agents read the sources on 17 Dec 2026; nothing here is built from it yet. It extends [the Open Code Review investigation](2026-12-17-open-code-review-investigation.md) and feeds [the plugin plan](2026-12-17-code-review-plugin-plan.md). The plan is not changed by this page.

Sources: `references/open-code-review` (ocr), `pr-agent`, `kodus-ai`, `pr-af`, `Orca-Code-Review`, `reviewd` (shallow clones), and the built-in `/code-review` of Claude Code (read from prompt strings inside the installed program, plus the public ultrareview page). Codex was not investigated. Claims about each source are that source's own code; where an agent could not confirm something, it says "not found".

## 1. One line each

| Option | What it really is |
|---|---|
| ocr | A Go CLI. One tool loop per file group, with a per-file coverage manifest, anchoring by quoted code, a conservative LLM filter, rounds with a confirmed-findings memory. |
| pr-agent (a newer fork) | Single-shot prompts, no tool loop. `/improve` is now an alias of `/review`. Strong on finding lifecycle across pushes and on safe posting. |
| kodus-ai | A queue-based service, 20-stage pipeline, agents with sandbox tools. Strong on rules as data, a refute-to-drop verifier, repeat suppression and evals. |
| pr-af | Meta-agents write reviewer dimensions per PR, then evidence pack, verifier, adversary, obligation pass, and a separate merge gate. Many model calls. |
| Orca-Code-Review | Not a multi-model panel. A hardened CI wrapper around ocr (pinned 1.3.13) with one judge model, a fail-closed gate and a commit status. |
| reviewd | A small local daemon. One prompt to an external agent CLI inside a git worktree per PR. Simple and honest, with known gaps. |
| Claude Code `/code-review` | Fixed review angles per effort level, a three-verdict verify step, a sweep pass, `--comment`, `--fix` and `--stack`. Ultra runs a cloud fleet. |

## 2. What each does that the others do not

| Idea | Where it is | Others |
|---|---|---|
| Per-file coverage manifest with failure classes and an honest terminal state | ocr | none; pr-agent has a coverage footer only |
| Find the line from quoted code, with a fallback chain | ocr; Orca adds a position filter on top | pr-agent, kodus, pr-af, reviewd, Claude use the model's line number (kodus snaps to hunks) |
| Conservative filter: remove only what the diff proves wrong | ocr | kodus and Claude use "drop only if refuted" in a verifier instead |
| Verifier whose default is keep (drop only on refutation) | kodus; Claude (max) has CONFIRMED, PLAUSIBLE, REFUTED | ocr's filter is similar in spirit |
| Evidence pack built by the program, not by an LLM | pr-af | kodus gives its agents tools instead |
| Adversary that is skeptical by default | pr-af | none |
| Obligation pass: find "this relies on that elsewhere", then verify the other end | pr-af | Claude's cross-file tracer angle is the nearest |
| Finding id stable across rewording and line moves, with active, resolved and dismissed states | pr-agent | kodus has a repeat check instead |
| Earlier findings and their outcomes go back into the next prompt | pr-agent, kodus; ocr in-run only | reviewd, pr-af, Claude: none |
| Rules as data: compiled detector, per-file shards, numbered rule ids, health and auto-pause | kodus | ocr has rule files per language only |
| Severity as its own model call | kodus | others: tag in the same call |
| Merge gate separate from severity; fail open on error | pr-af | Orca's gate is fail closed |
| Fail-closed gate and commit status | Orca | pr-af defaults to non-blocking on error |
| Independent judge with a severity floor (cannot drop a P0 or security finding) | Orca | none |
| Review cannot approve when work was incomplete | pr-af | ocr sets the manifest state but has no approve step |
| Fixed review angles: removed-behavior audit, cross-file tracer, language pitfalls, conventions | Claude | none |
| `pre_existing` severity and a `failure_scenario` field | Claude | none |
| Sweep: one fresh pass for defects not already listed | Claude | ocr's rounds are the nearest |
| `--fix` with a per-finding outcome | Claude | none |
| Stack of branches reviewed layer by layer | Claude | none |
| Grace round at budget end | ocr | none |
| Resume by per-file fingerprint | ocr | none |
| Idempotent posting with id markers, sticky summary, severity routing | ocr, pr-agent | Orca, reviewd, pr-af, Claude do not |
| Evals: paired must-act and must-not cases, floors from variance, funnel by stage | kodus | none |
| Drives an external agent CLI in a worktree | reviewd | Orca's local mode uses the host agent |
| Delegate mode: host model reviews, tool gives rules and coverage report | ocr, Orca (local) | none |

## 3. The key problems, and the best answer for each

| Problem | Best source | Missing or weak in |
|---|---|---|
| Prove which files were covered | ocr manifest | everything else |
| Put a finding on the right line | ocr quoted-code chain; Orca position check | the rest use the model's number |
| Cut false positives | kodus refute verifier, pr-af evidence pack, ocr filter | pr-agent (self-scored confidence), reviewd |
| Memory across pushes | pr-agent lifecycle, kodus repeat check | ocr (in-run only), reviewd |
| Merge gate | pr-af separate blocking call, Orca fail-closed status | ocr, kodus |
| Measure quality | kodus evals | Orca (tests only), reviewd, pr-agent |
| Avoid re-posting | pr-agent read-back verify | reviewd deletes and reposts |

## 4. Facts that correct a first impression

- Orca-Code-Review is not a multi-model panel. Its review is ocr. Its own additions are the judge, the gate and the hardening. A judge model is a different model from the reviewer on purpose; the recipe warns that the same model "agrees with itself".
- pr-agent no longer has a self-reflection or scoring pass for `/improve`.
- In Claude's `/code-review`, "confidence" has no numeric meaning. It is the effort level plus the verify verdict. The 0.7 to 1.0 score belongs to `/security-review`.
- Claude's high and xhigh levels run their angles in order in the main context, with no subagents. Only max uses subagent finders (medium confidence, read from prompt fragments).
- Claude's medium prompt and the cloud fleet's prompts were not found. Only the public page describes ultra.
- kodus's reactions do not train anything. Feedback changes the next review and the rule health only.

## 5. Weak points to avoid

| Weak point | Seen in |
|---|---|
| Line numbers trusted from the model | pr-agent, kodus (snapped), pr-af, reviewd, Claude |
| Delete all old comments and repost on each push | reviewd |
| A parse failure counted as zero findings, no retry | pr-af |
| Findings keyed by title (two with one title overwrite) | pr-af |
| Challenged findings still posted, only ranked lower | pr-af |
| Cost cap off by default | pr-af |
| A crashed run stays "in progress" forever | reviewd |
| YAML repair ladder instead of a schema | pr-agent |
| No dedupe in the diff path | ocr |
| Dismissals lost | ocr, reviewd |
| No human override of a block | Orca |
| Severity as a text tag, not a field | Orca |
| Test commands run through the model with no timeout | reviewd |
| A 4,600-line stage file | kodus |

## 6. What this means for `plugin-code-review`

Slice 1 already has the manifest, anchoring, dedupe and the finding states. These are the candidate additions, each tied to a source. They are options, not decisions.

| Candidate | From | Cost |
|---|---|---|
| Stable finding id from path plus normalised text; reopen a finding when its text returns | pr-agent | small: one function in `Finding.ts` |
| Feed earlier findings and their triage outcome into the next round (`confirmed_findings` already exists; add outcome and "dismissed means do not raise") | pr-agent, kodus | small |
| `pre_existing` as a severity or a flag, and `failure_scenario` as a field | Claude | small: manifest version 2 |
| Verdict field on a finding: confirmed, plausible, refuted | Claude | small |
| Refute-to-drop verifier as an operation (`review.verify`), default keep | kodus, Claude | medium: step cr6 |
| Conservative filter as an operation (`review.filter`) | ocr | medium: step cr6 |
| Merge gate as a separate pure function with fail-closed exit codes, and a commit status | Orca, pr-af | medium |
| Review cannot approve when the manifest is `partial` | pr-af | small |
| Evidence pack built by the program (code around the finding, callers) | pr-af | medium |
| Rules as data per file with numbered ids | kodus | large |
| Evals with paired cases and a funnel | kodus | large; best done before more prompt work |
| Fixed review angles in the reviewer agent's instructions | Claude | text; needs a benchmark report |
| `--fix` with a per-finding outcome | Claude | the `applied` finding state exists; the op does not |
| Idempotent posting with id markers, read-back verification | ocr, pr-agent | step cr8 |

## 7. Open questions for a decision

1. Is the first goal a better reviewer (angles, verify, filter), a better ledger (what slice 1 does), or a merge gate? They need different next steps.
2. Do we want the heavy pipeline of pr-af (many calls) or a light one (ocr, Claude high)? A depth setting could offer both, as Claude and pr-af do.
3. Should quality be measured first? Only kodus measures it. Without evals, every prompt choice here is a guess on our models.
4. Codex was not investigated. Do we want it compared?
