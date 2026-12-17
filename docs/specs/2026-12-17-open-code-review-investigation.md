# Open Code Review (`ocr`): investigation

Status: Investigation (read only, nothing built from it here). Source: `references/open-code-review` (alibaba/open-code-review, a Go CLI, shallow clone of 17 Dec 2026). Four agents read separate slices of the code. Paths below are relative to that clone. The plan that uses this page is [the code-review plugin plan](2026-12-17-code-review-plugin-plan.md).

## 1. What it is

`ocr` reads a Git diff, gives the changed files to an LLM that has tools, and returns line-anchored review comments. `ocr scan` does the same for whole files with no diff. It has three kinds of surface: a CLI, host-agent packaging (skills, plugins, ACP) and CI (a GitHub Action). The review logic lives only in the CLI. Every other surface runs the CLI and reads its JSON.

| Part | Where |
|---|---|
| Diff review pipeline | `internal/agent`, `internal/reviewtask`, `internal/diff`, `cmd/opencodereview/review_cmd.go` |
| Tool loop | `internal/llmloop`, `internal/tool`, `internal/llm`, `internal/mcp` |
| Scan, analysis, sessions, prompts | `internal/scan`, `internal/behaviortask`, `internal/session`, `internal/config` |
| Host surfaces | `plugins/`, `skills/`, `extensions/`, `acp/`, `action.yml` |

## 2. The review run, end to end

1. **Load the input.** Range mode runs `git diff --find-renames -U3 <merge-base> <to>`. Commit mode runs `git show`. Workspace mode takes one snapshot at the start (`internal/diff/git.go:225-289`).
2. **Select files.** A fixed ladder of gates, in order (`internal/agent/selection.go:36-102`): snapshot too big, binary, secret path (an include rule cannot override this), user exclude, user include (skips the later gates), extension allowlist, default excluded paths, deleted, too large (diff over a token limit). Deleted files stay as context and are never reviewed.
3. **Group files** (`internal/agent/grouping.go`). One file per group, or a bundle when churn is low, or an LLM groups them by index. Limits: 10 files per group, a group over the token budget splits per file. Any grouping error falls back to one file per group.
4. **Run each group** in its own goroutine, bounded by a semaphore (8) and a per-group timeout (`--timeout` minutes times the number of rounds).
5. **Inside a group** (`executeGroupSubtask`, `agent.go:1489`): an optional plan phase, then up to N rounds (effort low, medium, high is 1, 2, 3). Each round is a tool loop, then a comment worker drain, then an LLM review filter.
6. **Round 2 and later** drop the plan and add a `<confirmed_findings>` block (code cut to 200 characters, text to 300) that says "do not repeat them". A round that adds no new finding ends the loop. So does 30 confirmed findings.
7. **Finalize.** Write the manifest and the session, print JSON or text, exit non-zero when the manifest says so.

## 3. The tool loop

The model has a small tool set. The loop in `internal/llmloop/loop.go:297-464` does this each round: check cancel and token budget, call the model, split the answer into text and tool calls, run each tool, append results, check context size.

| Tool | Arguments | Notes |
|---|---|---|
| `code_comment` | `comments[]` of `content`, `existing_code`, `category`, `severity`, `path`, `suggestion_code?` | The only way to file a finding. Category and severity are normalised. An entry with no path or no content is dropped. |
| `task_done` | `state` DONE or FAILED | Ends the task. |
| `file_read` | `file_path`, `start_line`, `end_line`, `side?` | 500 lines, 2048 bytes a line, 256 KiB a result. |
| `file_find` | `query_name`, `case_sensitive` | 100 results, 10 s. |
| `code_search` | `search_text`, `file_patterns`, `case_sensitive`, `use_perl_regexp` | `git grep`, 100 matches, 10 s, literal by default. |
| `file_read_diff` | `path_array[]` | The diffs of the other changed files. |
| MCP tools | from the server | Same call path. No result cap found. |

Two other tools exist for other steps: `report_incorrect_comments` and `approve_all_comments` (the review filter only), and `context_read` and `submit_analysis` (the analysis task only).

### 3.1 Loop state machine

Constants: 3 empty rounds in a row stop the loop. Compression starts at 60% of the context (background) and is forced at 80%. Round budget is `MaxToolRequestTimes`.

```mermaid
stateDiagram-v2
    [*] --> Preflight
    Preflight --> DoneBudget: prompt over 80% in round 1
    Preflight --> CheckLimits
    CheckLimits --> Cancelled: ctx done
    CheckLimits --> Grace: token budget or rounds exhausted
    CheckLimits --> Requesting
    Requesting --> ToolExec: tool calls
    Requesting --> EmptyRound: no tool calls
    Requesting --> Grace: token budget error after start
    Requesting --> DoneBudget: token budget error before start
    Requesting --> Errored: other LLM error
    ToolExec --> Completed: task_done DONE
    ToolExec --> Errored: task_done FAILED
    ToolExec --> EmptyRound: no valid result
    ToolExec --> Appending
    EmptyRound --> StoppedEmpty: 3 in a row
    EmptyRound --> Appending: nudge message
    Appending --> CheckLimits
    Appending --> Compressing: 80% of context
    Compressing --> StoppedCompression: still 80%
    Compressing --> CheckLimits
    Grace --> Completed: code_comment or task_done ok
    Grace --> Incomplete
```

| State | Event | Guard | Next | Side effects |
|---|---|---|---|---|
| CheckLimits | ctx done | none | Cancelled | return the error |
| CheckLimits | limit | token budget over, or no rounds left | Grace | stop reason recorded |
| Requesting | no tool calls | none | EmptyRound | counter up, user nudge "You did not successfully call any tools" |
| ToolExec | `task_done` DONE | none | Completed | result text replaced by "Task completed successfully." |
| ToolExec | `task_done` FAILED | none | Errored | returns at once, even mid-batch |
| EmptyRound | third in a row | none | StoppedEmpty | |
| Appending | context at 80% | none | Compressing | LLM summary of the middle zone goes into `<previous_review_summary>` |
| Compressing | still at 80% | none | StoppedCompression | no grace round |
| Grace | one extra request | only `code_comment` and `task_done` offered | Completed or Incomplete | warning `review_limit_reached` |

Compression keeps three zones: frozen (first two messages), compress (the middle, summarised) and active (the latest whole rounds).

Tool failure streak (`reviewtask/tool_failure_streak.go:73-93`), per task and tool: failure 1 returns the error, failure 2 adds "second consecutive failure", failure 3 and later say the tool "has been skipped". A success resets it. A tool error never ends the loop.

## 4. Run lifecycle and the coverage manifest

The manifest (`internal/session/manifest.go`) is the contract with the caller. Each selected file is one item.

```mermaid
stateDiagram-v2
    [*] --> Excluded: gate said no
    [*] --> Selected
    Selected --> Reused: resume fingerprint matches
    Selected --> Dispatched
    Dispatched --> Completed: task_done, or stop with comments
    Dispatched --> Failed: error, panic, or stop without comments
    Selected --> Failed: finalize sweep (cancel, timeout, budget)
```

Run level: `LoadingInput`, `Selecting`, `Grouping`, `Dispatching`, `Draining`, `Finalizing`, then one terminal state: `complete`, `partial`, `failed` or `skipped`.

| Event | Result |
|---|---|
| zero files selected | Skipped |
| token look-ahead: used plus estimate over budget | stop scheduling, warning `token_budget_reached`, the rest fail with class `budget` (not a run failure) |
| group error | its items Failed, classified timeout, cancelled, configuration or provider |
| group panic | recovered, items Failed(panic) |
| group stops, no `task_done` | file Completed if it has comments, else Failed |
| context cancelled | finalize, return the comments so far with the error |
| finalize | `failed` if a run failure is set or all items failed, `skipped` if none selected, `complete` if none failed, else `partial` |

CLI exit: non-zero for `failed`, and for `partial` with any non-budget failure. A budget-only `partial` exits 0.

Item failure classes: provider, timeout, cancelled, configuration, input, budget, panic, unknown. Retry is only by `--resume <session>`, by per-file fingerprint (`sha256` of path and content for scan).

## 5. Line anchoring and false-positive control

**Anchoring.** The model gives `existing_code`, and the code works out `start_line` and `end_line` (`reviewtask/tools.go:111-166`, `internal/diff/resolver.go`):

1. If lines are already set, done.
2. Match in the diff hunks: new side, new side without blank lines, then old side. Lines are trimmed, a leading `+` or `-` is dropped, blanks are dropped, and the match must be one consecutive run.
3. Match in the full new file content.
4. If exactly one other reviewed file matches, move the comment there (warning `comment_refiled`).
5. Ask the LLM for a better `existing_code` and match again (`relocation.go`).
6. If all fail, the comment is kept with lines 0 and 0. Consumers must treat 0/0 as "file level".

**Dedupe.** There is none in the diff path. `CommentCollector.Add` only appends. Repeats are prevented by the `<confirmed_findings>` prompt and by the review filter. Scan has its own dedupe task per batch.

**Review filter** (`config/template/prompts/review_filter_task_*`). It is conservative: "remove only the comments that this diff proves to be factually wrong" and "when your evidence falls short of proof, approve". Two grounds only: A (the code the comment describes is absent from its file's diff) and B (a diff line literally contradicts the claim). Some subjects are never removed: memory safety, concurrency, linkage and declaration consistency, behaviour or compatibility change, an unused parameter. Output is one call: `report_incorrect_comments` or `approve_all_comments`.

## 6. Scan, analysis and sessions

**Scan** (`internal/scan`). Reviews whole files from the working tree. It has its own template, no grouping, no review filter and no manifest. Files are batched (by language, by directory or none, 50 a batch) and run one batch at a time, 8 files at a time inside a batch. Per file: optional plan (only if the file has 200 lines or more, at most 5 checkpoints, "if unsure, omit it"), then the main task. After each batch, a dedupe call runs when the batch has enough comments. At the end, an optional project summary.

**Analysis** (`internal/behaviortask`) is a separate "behaviour and impact" report, run with `--analysis`. One tool loop ends in `submit_analysis`. Every claim must cite an observation id `[[obs-000001]]`. It writes `result.json`, `report.md` and `trace.jsonl` outside the repo. Prompt rule: "Do not perform a general finding hunt".

**Sessions.** Every run writes `~/.opencodereview/sessions/<repo>/<id>.jsonl` (mode 0600) plus a lock file that is held while the run lives. Records: `session_start`, `llm_request`, `llm_response`, `llm_error`, `tool_call`, `review_item_done|reused|failed`, `resume_lineage`, `session_end`. A session with no `session_end` and a free lock is derived as aborted. Resume drops a torn last line.

```mermaid
stateDiagram-v2
    [*] --> Created
    Created --> Running: session_start, lock held
    Created --> PersistFailed: writer error
    Running --> Ended: Finalize writes session_end
    Running --> Aborted: process dies (derived from the lock)
    Aborted --> Resumed: --resume
```

## 7. Prompt architecture

| Prompt | Role |
|---|---|
| `main_task_system.md`, `main_task_user.md` | Diff review. Inputs: files, diffs, date, background, rules, plan guidance, confirmed comments. |
| `plan_task_*` | Risk checklist before review. Severity scale in it: high (security, data loss, crash), medium (performance, maintainability, edge cases), low (style). "Do not invent issues to fill the list." |
| `review_filter_task_*` | Fact check (section 5). |
| `grouping_task_*` | Group files by index. |
| `RE_LOCATION_TASK` | Re-find a code snippet. |
| `MEMORY_COMPRESSION_TASK` | Summarise the middle of a long conversation. |
| scan `MAIN_TASK`, `PLAN_TASK`, `DEDUP_TASK`, `PROJECT_SUMMARY_TASK` | Scan versions. |
| `behavior_*` | Analysis. |

Quality-driving rules in the main prompts: review every file in the list one by one; never comment on unchanged, deleted or generated code; never produce a comment about a file outside the review set; a header, interface or config counterpart is not covered by reviewing the implementation; at most 2 to 3 tool calls per finding; do not re-read the current file; batch `code_comment` calls; end with `task_done` as soon as a quick sweep finds nothing. "critical" severity has no definition in any prompt.

**Rules** (`{{system_rule}}`). Precedence, first match wins: `--rule` file, project `.opencodereview/rule.json`, global `~/.opencodereview/rule.json`, embedded rules. Embedded: a default (correctness, security, performance, maintainability, test coverage) and about 70 per-language documents mapped by glob. A rule file is `.md`, `.txt` or `.markdown`, at most 512 KB, and in strict mode must stay inside the repo. Rules text is joined as "System-Specific Rules (Mandatory)" plus "User-Specific Rules (Mandatory)".

**Config.** Provider resolution order: config file, `OCR_LLM_*` env, Claude Code `ANTHROPIC_*` env, shell rc file. Effort presets map to 1, 2 or 3 rounds.

## 8. LLM layer

One interface, `CompletionsWithCtx(ctx, ChatRequest)`. Protocols: Anthropic (and Bedrock), OpenAI chat, OpenAI responses. About 31 provider presets. Retry is in the SDKs (5 tries). Prompt caching: Anthropic `cache_control` on the last system block, last tool and last content block; OpenAI `prompt_cache_key` from the session id (64 characters at most). Default request timeout 5 minutes. Token count by tiktoken.

## 9. Host surfaces

| Surface | How it works |
|---|---|
| Claude Code plugin | Two slash commands that run `ocr review --audience agent` (native) or `ocr delegate` (host model does the review). |
| Skills `open-code-review`, `open-code-review-delegate` | Canonical text in `skills/`, copied into the Copilot, Codex, Cursor, Antigravity and Kimi packages. A CI check keeps the copies equal. |
| OpenCode plugin | TypeScript, four tools and four commands. |
| VS Code, IntelliJ | Spawn the CLI with `--format json`, show comments as threads. |
| `ocr-acp` | ACP v1 over stdio. Commands `/review` and `/scan`. |
| GitHub Action | Runs `ocr review --format json` and posts inline comments. |

### 9.1 Native skill rules (`skills/open-code-review/SKILL.md`)

- Run `ocr review --audience agent --analysis --format json --background "<business context>"`.
- Treat every comment, even low severity, as a claim the host agent must check. Report two groups: Reproduced and Uncertain.
- Review only: ask before changing files. "Review and fix": fix, but ask before committing.
- A comment with lines 0 and 0 is mispositioned: locate it by hand and report at file level.
- Do not retry blindly on a non-zero exit.

### 9.2 Delegate mode

The model of the host does the review. `ocr delegate preview` lists the files and mode. `ocr delegate rule <paths>` returns the rules grouped by identical source, pattern and text (`internal/delegate/rulegroup.go`). The host reads the diffs with git, then reports per file `reviewed` or `skipped` with a reason, and `total_files`, `reviewed_files`, `skipped_files`, `coverage_rate`. No LLM key is needed on the `ocr` side.

### 9.3 IDE flow

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Running: start
    Running --> Cancelled: cancel (kill the process tree)
    Running --> Failed: spawn error, non-zero exit, unknown status
    Running --> Empty: ok and 0 comments
    Running --> Done: comments > 0
    Done --> Pending: each comment becomes a thread
    Pending --> Applied: apply (workspace mode only)
    Pending --> Discarded
    Pending --> FalsePositive
```

`ReviewState`: `idle | running | done | empty | cancelled | failed`. `CommentStatus`: `pending | applied | discarded | falsePositive`. Discard and false positive are UI state only. No feedback reaches the CLI.

### 9.4 JSON envelope (`cmd/opencodereview/output.go:367-388`)

`schema_version, review_status, analysis, analysis_raw, analysis_meta, status, llm, trace_id, message, summary, tool_calls, comments[], groups, warnings, project_summary, resume, session_id, manifest, retry_report`. Comment: `path, content, suggestion_code, existing_code, start_line, end_line, thinking, category, severity`. Categories: bug, security, performance, maintainability, test, style, documentation, other. Severities: critical, high, medium, low. Status values: `success, complete, partial, failed, skipped, completed_with_warnings, completed_with_errors`. Consumers must accept unknown values.

### 9.5 GitHub Action (`action.yml`, `scripts/github-actions/post-review-comments.js`)

Trigger `pull_request_target`. Flow: resolve refs, fetch the head fork-safe, compute merge base, run `ocr review`, upload the JSON, post comments. Posting rules worth copying:

- Inline comments go in batched `pulls.createReview`. On 422 filter them against the PR diff hunks and retry. Then fall back to one comment per call.
- Each comment has an id marker `<!-- ocr-N-N-hex -->`, so a retry skips what is already posted.
- A sticky summary comment is updated in place (`<!-- ocr-summary -->`).
- Incremental mode skips comments that overlap earlier ones (IoU 0.5).
- Routing: comments under a severity threshold, or in listed categories, go to the summary instead of inline.
- Optional resolve of outdated threads through GraphQL.

## 9.6 ACP

`initialize`, `session/new`, `session/prompt`, `session/cancel`, `session/close`. Notifications: `available_commands_update`, `agent_message`, `tool_call` and `tool_call_update`. Stop reasons: `end_turn` (also for rejection and timeout, with `_meta.ocr.kind`) and `cancelled`. Review accepts only `--effort`, `--no-filter`, `--background`, `--background-file`.

## 10. What to copy, what to skip

Copy:

- The manifest as the one source of truth for coverage, with per-item states and failure classes.
- Anchoring by `existing_code` with a fall-back chain, and the 0/0 "file level" convention.
- A conservative second pass that removes only comments the diff proves wrong.
- Rounds with a "confirmed findings" memory and stop-on-no-new-findings.
- Grace round: when a budget ends, give the model one last call that offers only the filing tools.
- Idempotent posting with an id marker, sticky summary, severity routing.
- Delegate mode (host model reviews, tool gives rules and coverage report).

Skip or change:

- No dedupe in the diff path: add a real one (same path, overlapping lines, same category).
- Discard and false-positive feedback is lost: store it and feed it back as a rule or a filter hint.
- Severity "critical" has no definition: define it.
- Sessions are JSONL files: use plugin data collections and change events instead.

## 11. Not covered

`grouping_task_*` prompt text, the IDEA apply code, non-GitHub CI scripts, the viewer internals and `pages/` were skimmed or not read.
