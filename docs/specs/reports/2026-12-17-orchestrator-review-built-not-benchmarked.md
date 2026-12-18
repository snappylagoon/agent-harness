# Orchestrator review run: built, not benchmarked

Status: Built, not benchmarked.

## Context

Step s4 of the [orchestrator delegation and review plan](../2026-12-17-orchestrator-delegation-review-plan.md) adds the review run. A finished `builder` result may carry `review="requested"`. A `reviewer` delegate then checks the work and gives one verdict with `issue_review`.

## Gated texts that changed or are new

- `config/agents/reviewer.agent.yaml`: `issue_write` is gone from the tools; `issue_review` and `agent_session` are added. The instructions say to read the origin turn and the worker session, check the work against the task and call `issue_review` once.
- `issue_review` description (`ISSUE_REVIEW_DESCRIPTION`): new tool text from step s3, registered here.
- `review="requested"` (`DELEGATE_REVIEW_ATTRIBUTE`): the attribute of a builder result.

## What was built

The review run, the attribute, the `reviewer` link, the reviewer file and the three gate rows. Code tests cover each rule.

## What was NOT measured

- Whether the orchestrator launches the review when `review="requested"` arrives. The orchestrator and builder prompt text did not change.
- Tokens and time of one review.
- Task precision: false `complete` verdicts and false `incomplete` verdicts.

## Benchmark design (step s6)

Run a set of tasks with known outcomes (finished and unfinished work) with `delegation.review` set to `reviewer`, on the live profile, and compare against the setting off. Count review launches, false completes, false incompletes, tokens and time. This needs approval for a paid run. The orchestrator and builder prompt text wait for this report.
