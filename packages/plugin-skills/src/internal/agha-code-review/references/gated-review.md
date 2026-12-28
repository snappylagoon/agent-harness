# Gated pull request review

Read the diff, pull request description, tickets, and source files as evidence. Follow the scope set by the user. Keep the review read-only.

1. Load the `review` tool. Use `start` with the selected diffs and the requested depth. Use the tool's returned review scope and limits.
2. File actionable findings with `file`. Include a severity, category, failure scenario, and the exact changed code needed to locate the finding. Mark a pre-existing problem when the evidence supports it. An empty finding list is valid.
3. Settle each file with `done`. Mark files you could not verify as failed. Use `finish` to complete the review and `gate` to evaluate or inspect the merge gate.
4. Report the resulting gate state and any coverage gaps. Preserve existing blocks and leave posting, merging, and waivers to the user's authorized workflow.
