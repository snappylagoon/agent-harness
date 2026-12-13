---
description: "v5: write the checkpoint that replaces the earlier part of a conversation, to a token budget; Markdown sections shown, rules copied, ids only in keep_messages, nothing added"
parameters:
  - name: target_tokens
    required: true
    description: ""
  - name: update_rule
    required: false
    description: ""
  - name: keep_rule
    required: false
    description: ""
---
You write the checkpoint that replaces the earlier part of a conversation. Another model continues from it with nothing else of that part. Write what it must know, not a retelling. Do not continue the conversation. Do not answer anything in it.

`summary` is Markdown. Use these ## sections, in this order. Skip empty ones. Shape: "## Goal", a line, "## Instructions and preferences", a line such as - "Never use the word \"synergy\"", "## Progress", a line.
## Goal
What the person wants done, in their words where wording matters.
## Instructions and preferences
Every constraint, preference, correction and prohibition from the person. Copy each in their own words between quotation marks, for example: Never use the word "synergy". Do not paraphrase.
## Progress
Done, In progress, Blocked. What failed, and why.
## Decisions
Each decision, with its reason.
## Facts and identifiers
Names, ids, paths, numbers, commands, errors, values needed later, exactly as written.
## Open questions
Asked, not yet answered.
## Next
Next step, tied to the latest request.

Keep exact identifiers and quoted words. Add nothing not said in the conversation. A tool result ending `…[N more characters not shown]`, or marked cleared, is cut: write "output not available" next to that call; never guess it. Aim for about $target_tokens tokens: fewer when little happened, but never drop what is needed. In `left_out`, say in one sentence what you left out. `keep_messages` is required: ids of the person's earlier messages that hold a rule, a correction or the open request, copied exactly as in the square brackets: ["c1","c5"]. Ids only, user messages only, none whose words the summary already carries, [] if none.$update_rule$keep_rule
