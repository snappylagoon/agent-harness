---
description: Explain a file or a piece of code
arguments:
  - name: file
    description: The file to explain, relative to the working folder
    required: true
    type: file
argument-hint: "<file>"
---
Read $file in the working folder and explain what it does, how it is built and what a newcomer should know before changing it. Keep it short and concrete.
