# Commands

One markdown file here is one command a person starts with `/name` in the chat (docs/COMMANDS.md). The commands plugin reads this
folder (a `commands-directory` row, or the `commands-examples` row, which has these five files built in) and follows edits while the
kernel runs. `README.md` is not a command.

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

- The file name is the command name (`review.md` is `/review`); a subfolder is a namespace (`git/status.md` is `/git:status`).
- Front matter keys: `name` (replaces the file name), `description`, `arguments` (a list of names, or tables with `name`, `description`,
  `required`, `type` and `choices`), `argument-hint`, `model`, `allowed-tools`, `confirm` and `override`.
- The body is the template of the message. `$ARGUMENTS` is the text after the name as typed, `$1` to `$9` are its words, `$name` is a
  declared argument, `$$` is a dollar sign.
- A file that cannot be read is refused by name and the last good version keeps serving. A file named like a built-in is listed beside
  it and answers only with `override: true`.

In the desktop app a person writes, imports and exports their own commands (`commands.save`, `import`, `export`): each is a flat `<name>.md` in the user's commands folder. A saved file may not carry `override: true`, `confirm: true`, `model` or `allowed-tools`, nor a namespaced name (docs/COMMANDS.md, "Writing, importing and exporting"); a file dropped into the folder by hand is read with the rules above.

The five files here are examples: `/review`, `/explain-file` (the built-in `/explain <key>` explains a setting, so the file takes another name), `/summarize`, `/commit-message` and `/test-plan`.
