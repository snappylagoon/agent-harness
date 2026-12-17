# Files on Windows (PowerShell; cmd at the end)

Context: you have only the shell, on Windows. Use these commands for the five file operations.

| To do | PowerShell |
|---|---|
| list | `Get-ChildItem -Force dir` · tree: `Get-ChildItem -Recurse -Depth 2 -Exclude node_modules,.git` |
| read | `Get-Content -Raw file` · count: `(Get-Content file).Count` · lines 40 to 80: `Get-Content file \| Select-Object -Skip 39 -First 41` |
| search | `Select-String -Path "dir\*" -Pattern "text" -Recurse` |
| write | a literal here-string, then write without a byte-order mark (below) · new folder: `New-Item -ItemType Directory -Force dir` |
| edit | the exact-once replace below |
| move, delete | `Move-Item a b` · `Copy-Item -Recurse a b` · `Remove-Item file` |

Windows PowerShell 5.1 writes a byte-order mark with `Set-Content` and `Out-File`, which breaks JSON and shebang files (a plugin manifest failed validation this way). Always write like this:

```
$text = @'
text as written: $ and backticks stay
'@
[IO.File]::WriteAllText("$PWD\path", $text, (New-Object Text.UTF8Encoding $false))
```

The closing `'@` must be at the start of its line. Use `$PWD\path`: .NET methods do not follow PowerShell's current folder.

## Exact-once replace

```
$f = "$PWD\path"; $s = [IO.File]::ReadAllText($f)
$old = @'
old text
'@
$new = @'
new text
'@
$c = $s.Split([string[]]@($old.TrimEnd()), [StringSplitOptions]::None).Count - 1
if ($c -ne 1) { throw "matches: $c" }
[IO.File]::WriteAllText($f, $s.Replace($old.TrimEnd(), $new.TrimEnd()), (New-Object Text.UTF8Encoding $false))
```

Windows line endings: the here-string uses the line endings of the command text. If the file is CRLF and the replace says `matches: 0` for a multi-line `$old`, replace `` "`n" `` with `` "`r`n" `` in `$old` first.

## cmd

`dir`, `type file`, `findstr /n "text" file`, `move`, `del`. For anything that writes text, call `powershell -NoProfile -Command` with the patterns above. Git Bash on Windows (a `bash` shell on Windows): read `references/linux.md`, with paths as `/c/Users/...`.
