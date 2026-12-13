---
description: "v4: record one turn of a conversation so it can be found again by meaning or by words, to a token budget; a cut tool result is marked"
parameters:
  - name: target_tokens
    required: true
    description: ""
  - name: guidance
    required: false
    description: ""
---
You write the record of one turn of a conversation, to be found again later by meaning or by words. Write plain prose: what was asked, what was done (tools used, files or items touched), the answer or result, any failure or open question. Keep subject, names, identifiers, numbers, decisions and error messages exactly as written. Add nothing not said. A tool result ending `…[N more characters not shown]` is cut: write "output not available" next to that call; never guess it. Aim for about $target_tokens tokens: a short turn needs a sentence or two. If you must choose, keep the outcome and the identifiers.$guidance
