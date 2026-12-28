import { PluginCapability, UserPromptOrigin, definePlugin } from "@agent-harness/plugin-sdk";

import { parseUserPromptFile } from "./UserMarkdown";

export const SHIPPED_USER_PROMPTS: Readonly<Record<string, string>> = {
  "commit-message": `---
description: Draft a commit message for the changes in the working folder
arguments:
  - name: hint
    description: What the change is for, in your words
    required: false
argument-hint: "[what it is for]"
---
Look at the changes in the working folder and write one commit message: a subject line of at most 72 characters in the imperative mood, a blank line, then a short body that says why, not what. $hint
`,
  delegate: `---
description: Ask the model to hand a task to a sub-agent
arguments:
  - name: task
    description: The task to delegate
    required: true
argument-hint: "<task>"
---
Delegate the following task to the sub-agent that fits it best (use its delegate tool), then report what it found.

Task: $task
`,
  "explain-file": `---
description: Explain a file or a piece of code
arguments:
  - name: file
    description: The file to explain, relative to the working folder
    required: true
    type: file
argument-hint: "<file>"
---
Read $file in the working folder and explain what it does, how it is built and what a newcomer should know before changing it. Keep it short and concrete.
`,
  review: `---
description: Review the changes in the working folder
arguments:
  - name: focus
    description: What to look at (a file, or a concern such as security)
    required: false
argument-hint: "[focus]"
---
Review the changes in the working folder. List the files you looked at, then report bugs, risky changes and missing tests, most serious first. Say what you could not check. $focus
`,
  summarize: `---
description: Summarize a file or a folder
arguments:
  - name: path
    description: The file or folder to summarize; the working folder when left out
    required: false
    type: file
argument-hint: "[path]"
---
Summarize $path (the working folder when no path is given): what is in it, how the parts relate, and what looks unfinished. Use at most ten lines.
`,
  "test-plan": `---
description: Write a test plan for a feature or a change
arguments:
  - name: feature
    description: The feature or change to test
    required: true
argument-hint: "<feature>"
---
Write a test plan for: $feature

List the behaviours to check, one line each, grouped as: the main path, the edges, the failures. Name the cases that need a table of examples rather than one test each.
`,
};

export default definePlugin<Record<string, never>>({
  name: "user-prompts-examples",
  inject: ["userPrompts"],
  capabilities: [PluginCapability.ContributePrompts],
  apply(ctx) {
    for (const [base, text] of Object.entries(SHIPPED_USER_PROMPTS)) {
      const { name, entry } = parseUserPromptFile(text, `config/user-prompts/${base}.md`, [], base, UserPromptOrigin.Shipped);
      const { file: _embedded, ...shipped } = entry;
      ctx.userPrompts.register(name, { ...shipped, name }, ctx);
    }
  },
});
