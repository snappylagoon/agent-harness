# Script runner

`@agent-harness/script-runner` (`packages/script-runner`) runs one script (TypeScript, bash or Python) with a JSON input, under limits, and returns one result. It is the shared engine of the script tools ([plan](specs/2026-12-17-script-tools-plan.md)). Status: the package exists and is tested. The automation executor has an adapter to it (see [AUTOMATION.md](AUTOMATION.md), "Shared script runner"), but execution stays refused until the isolation acceptance passes.

## The entry

`run(request, deps?)` returns a `RunResult`. It rejects with `ScriptRunnerError` only when the run cannot start (`runtime_missing`, `bad_request`). Every other end is a result.

| `RunRequest` field | Meaning |
|---|---|
| `language` | `typescript`, `bash` or `python` (`ScriptLanguage`) |
| `file` | the script, an absolute path |
| `cwd` | the working folder of the script |
| `input` | a JSON object (not an array, not null); written to stdin |
| `timeoutMs` | default 30 000, clamped to 1 to 600 000 |
| `env` | names of parent variables the script may see |
| `dataDir` | the runner's own folder (see "Files in the data folder") |
| `signal` | an `AbortSignal` that ends the run |
| `maxOutputBytes` | stdout kept in memory, default 1 MiB |

## The three runtimes

`resolveRuntime(language)` finds the interpreter once and keeps it for 60 seconds. A failed run drops the cached runtime of its language (`invalidateRuntime`).

| Language | How it is resolved | Flags |
|---|---|---|
| `typescript` | `process.execPath` when it is Bun; else `Bun.which("bun")`; else the compiled host itself with `BUN_BE_BUN=1` | `--no-env-file --no-install --config=<empty bunfig> run <file>` |
| `bash` | Unix: `bash` (it must answer `--version`), else `sh`. Windows: only Git Bash (`Program Files\Git`, `%LOCALAPPDATA%\Programs\Git`, or the root of `git` on `PATH`); never PowerShell, never the `System32` or `WindowsApps` launcher | `<file>` |
| `python` | the first of `uv run --no-project python`, `python3`, `python`, `py -3` whose `--version` exits 0 and prints `Python 3.x` (the Microsoft Store stub is refused) | `-I -X utf8 <file>` |

The detection probes run for at most 5 seconds each.

### The `runtime_missing` error

When no interpreter is found, `run` rejects with code `runtime_missing`. The message says what to install:

| Language | Install |
|---|---|
| `typescript` | Bun (https://bun.sh), then restart the app |
| `bash` | Unix: bash. Windows: Git for Windows (https://git-scm.com/download/win), then restart the app |
| `python` | Python 3 (https://www.python.org) or uv (https://docs.astral.sh/uv/), then restart the app |

## The contract of a script

- **stdin**: one JSON object (`input`).
- **stdout**: one JSON envelope `{ "ok": boolean, "text": string, "files": string[] }` (`files` is optional). `parseEnvelope` accepts nothing else.
- When stdout is not that envelope (or it was cut by the cap), the result is `finished` with `envelope: null` and `unstructured: true`; `text` is the capped raw stdout.
- A non-zero exit is `failed` with the exit code and the tail of stderr (4 000 characters).

## The result

| `status` | When | Fields besides `durationMs` and `stderrTail` |
|---|---|---|
| `finished` | exit code 0 | `envelope`, `unstructured`, `text`, `cutBytes`, `spillPath?` |
| `failed` | exit code not 0, a signal, or a start error | `exitCode`, `message` |
| `timed_out` | the timeout passed | `timeoutMs` |
| `aborted` | the signal fired | none |

## Limits

- **Timeout**: 30 s by default, 600 s at most. At the end the process tree is killed (a process group on Unix, `taskkill /T /F` on Windows). A grandchild that keeps a pipe open is given up on after 2 seconds.
- **Output cap**: stdout keeps the first and the last half of `maxOutputBytes` with a `[n bytes cut]` marker. A cut output is also written whole to `spill-<stamp>.out` in the data folder (up to 50 MB; `spillPath` names it). A cut output is never parsed as an envelope.

## Environment allow-list

The script does not get the parent environment. It gets only:

- Windows: `SystemRoot`, `TEMP`, `TMP`. Other systems: `TMPDIR`.
- `PATH`: the interpreter's folders, then the system path (`System32` and the Windows folder, or `/usr/bin:/bin`).
- The names in `request.env`, copied when set in the parent (the name must be a plain identifier; `PATH` is refused).
- Variables of the runner itself (`BUN_BE_BUN=1` for the compiled host).

A secret is passed by reference, never by value in `env`.

## Run states

One reducer, `reduceRun` in `RunState.ts`. An event that does not apply is ignored (stale).

| From | Event | To |
|---|---|---|
| `starting` | `spawned` | `running` |
| `starting` | `spawn_error` | `failed` |
| `starting`, `running` | `exited` with code 0 | `finished` |
| `starting`, `running` | `exited` with another code or a signal | `failed` |
| `starting`, `running` | `timeout` | `timed_out` |
| `starting`, `running` | `abort` | `aborted` |
| `running` | `spawn_error` | unchanged |
| a terminal state | any event | unchanged |

## Files in the data folder

`dataDir` is made when missing. It holds `empty.bunfig.toml` (TypeScript only), `stderr.log` (every stderr chunk, appended) and the spill files.

## In the packaged app

The package follows [BUNDLE_CONTRACT.md](BUNDLE_CONTRACT.md):

- Every child (the script, the detection probes, `taskkill`) starts with `windowsHide: true`.
- The environment is built from the allow-list above; `process.env` is never spread. The probes get only `PATH`, `SystemRoot`, `TEMP` and `TMP`.
- The empty bunfig for `--config=` is written into the data folder at run time. It is not read from the source tree, so a `bunfig.toml` in the working folder is never read.
- The package has no `import.meta.url` or `import.meta.dir` lookup and no worker.
- The output cap is a small copy of `OutputCap` in `packages/agent`, which this package may not import.

Tests are in `packages/script-runner/tests` (`bun test packages/script-runner`).
