---
name: agha-shell-files
description: "Lists, reads, creates, edits, moves and searches files with the shell tool alone, with safe patterns per platform."
when_to_use: "You have `bash` but no list_files, read_file, write_file or edit_file tool, and must work with files."
loading: on_demand
---
Context: you only have the shell. The `bash` tool description names the shell and system. Read only the matching reference.

| Shell | Read |
|---|---|
| Linux | `references/linux.md` |
| macOS | `references/macos.md` |
| Windows PowerShell or cmd | `references/windows-powershell.md` |
| Phone or tablet | `references/mobile.md` (not supported) |

Each reference has five operations: list, read, write, edit (exact-once replace), move or delete.

## Rules

- Read before you edit. After an edit, show the changed lines or `git diff --stat`.
- Write small files whole. Replace only the changed place in big files.
- Edit by exact-once replace. On `matches: 0` or `matches: 3`, add context lines until it is 1.
- UTF-8 without a byte-order mark. Keep the line endings.
- Never `echo "..." > file` for code. Use a quoted heredoc (a here-string on PowerShell).
- Quote paths with spaces. Say what and why before `rm`, `mv` and writes.
- No `node` or `bun` on the PATH: rewrite the whole file.
