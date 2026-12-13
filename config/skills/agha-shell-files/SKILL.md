---
name: agha-shell-files
description: "Lists, reads, creates, edits, moves and searches files with the shell tool alone, with the safe patterns per platform (Linux, macOS, Windows PowerShell)."
when_to_use: "You have `bash` but no list_files, read_file, write_file or edit_file tool, and must work with files."
loading: on_demand
---
# Files with the shell tool only

The `bash` tool description names the shell and the system ("... on Windows"). Load the one reference that matches, and only that one:

| The tool says | Read |
|---|---|
| Bash or sh on Linux | `references/linux.md` |
| Bash, sh or zsh on macOS | `references/macos.md` |
| PowerShell or cmd on Windows | `references/windows-powershell.md` |
| a phone or tablet | `references/mobile.md` (not supported yet) |

Every reference has the same five operations, in the same order: list, read (whole, a line range, search), write (create or replace), edit (exact-once replace), move or delete.

## Rules for every platform

- Read before you edit; after an edit, print the changed lines or run `git diff --stat`.
- Write whole small files; replace only the place that changes in big ones.
- Edit with the exact-once replace: it changes nothing unless the old text matches once. When it says `matches: 0` or `matches: 3`, add surrounding lines until it is 1.
- UTF-8 without a byte-order mark; keep the file's line endings.
- Never `echo "..." > file` for code: quotes and `$` break it. Use the quoted heredoc (here-string on PowerShell).
- Quote paths with spaces. `rm`, `mv` and every write ask a person: say what and why.
- No `node` and no `bun` on the PATH: rewrite the whole file with the heredoc instead of the replace.
