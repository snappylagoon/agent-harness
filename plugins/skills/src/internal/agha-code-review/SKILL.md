---
name: agha-code-review
description: Reviews a change for correctness and regressions with severity-ranked findings.
when_to_use: Use for a diff, pull request, change set, or requested review of selected source files.
loading: on_demand
allowed-tools: [bash, file_read]
---
Confirm the review scope. Examine the change and enough surrounding code to understand its behavior. Review requests stay read-only. Report findings before proposing any follow-up edits.

| Need | Reference |
| --- | --- |
| Finding, regression, severity, or verification gap | `references/glossary.md` |
| Review the diff, trace behavior, and report findings | `references/workflow.md` |
| Record a pull request review or evaluate a merge gate | `references/gated-review.md` |

Read the relevant reference with `skills` op `file`. Rank findings by impact and likelihood. For each, include the location, affected behavior, and smallest corrective change. Say what you could not verify. A project review record or merge gate still follows the code-review plugin's workflow.
