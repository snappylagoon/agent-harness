---
description: Ask the model to hand a task to a sub-agent
arguments:
  - name: task
    description: The task to delegate
    required: true
argument-hint: "<task>"
---
Delegate the following task to the sub-agent that fits it best (use its delegate tool), then report what it found.

Task: $task
