# User Prompts

One markdown file here is one reusable user prompt a person references with `!name` (or picks from `/` or `/p:`) in the chat. The user prompts plugin reads this folder (a `user-prompts-directory` row, or `user-prompts-examples`, which ships these six files built in) and follows edits while the kernel runs. `README.md` is not a prompt.

## Format

```markdown
---
description: Review the changes in the working folder
arguments:
  - name: focus
    description: What to look at
    required: false
argument-hint: "[focus]"
---
Review the changes in the working folder. $focus
```

- The file name is the prompt name (`review.md` is `!review`); a subfolder is a namespace (`git/status.md` is `!git:status`).
- Front matter keys: `name` (replaces the file name), `description`, `arguments` (a list of names, or tables with `name`, `description`, `required`, `type` and `choices`), `argument-hint`, and `override`.
- The body is the template of the prompt. `$ARGUMENTS` is the text after the `!name` pill, `$1` to `$9` are its words, `$name` is a declared argument, `$$` is a dollar sign.
- In the desktop app a person writes, imports and exports their own prompts (`user_prompts.save`, `import`, `export`) in Settings -> Prompts: each is a flat `<name>.md` in `<app data>/user-prompts`.

The six files here are examples: `!review`, `!explain-file`, `!summarize`, `!commit-message`, `!test-plan`, and `!delegate`.
