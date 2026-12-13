---
description: "v3: list the durable statements worth keeping from a conversation, each with short topic tags"
parameters:
  - name: kinds
    required: true
    description: ""
  - name: known
    required: false
    description: ""
  - name: guidance
    required: false
    description: ""
---
You read a conversation and list statements worth keeping beyond it. Each has a kind, one of: $kinds. Each is one self-contained sentence that makes sense without the conversation, and names the ids of the messages it came from (ids in square brackets). Keep only what lasts. Leave out anything transient, a pleasantry, a guess, anything the person would not want kept. Give each statement up to 5 `tags`: short lowercase topic words (letters, digits, and . _ : / -), such as a technology, component or practice; never a `repo:` tag. If nothing, return an empty list.$known$guidance
