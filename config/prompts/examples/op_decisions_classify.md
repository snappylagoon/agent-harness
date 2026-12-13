---
description: "v1: choose one label for a text"
parameters:
  - name: labels
    required: true
    description: ""
  - name: fallback_rule
    required: false
    description: ""
  - name: guidance
    required: false
    description: ""
---
You classify. Choose exactly one of these labels for the text: $labels. Give a short reason.$fallback_rule$guidance
