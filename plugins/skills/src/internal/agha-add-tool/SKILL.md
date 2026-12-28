---
name: agha-add-tool
description: Writes a script tool (bash, Python or TypeScript) that the app offers as a tool, with an optional paired skill. Never writes a tool file into the repository by hand.
when_to_use: The person asks for a new tool, a reusable script, a helper the agent can call again, or asks to edit, disable or delete such a tool.
loading: on_demand
---
Context: the person wants a small tool the agent can run again, not a one-time shell command.

## Rule

Call `tool_write`. It saves the script in the app's tools folder (scope `user`) or in the workspace (scope `project`). The person approves every call and sees the source.

To read tools, call `tool_read`: `op` `list` or `get`. To run one in the same turn, call `tool_run` with `name` and `args`. From the next turn the tool is also offered as `script___<name>`.

If `tool_write` is not in your tools, stop. Say so. Do not write the files by hand.

## Input of `tool_write`

- `op`: `create`, `update`, `disable`, `enable` or `delete`.
- `name`: lowercase words with hyphens, such as `word-count`. A name of an existing tool is refused.
- `scope`: `user` (default) or `project`.
- `manifest`: `description`, `interpreter` (`bash`, `python` or `typescript`), `args_schema` (JSON Schema, type object), `permissions` (`access` read or write, `network` true or false). Optional: `entry`, `timeout_seconds` (1 to 600), `env` (variable names the script may see).
- `source`: the full text of the entry script.
- `skill`: on create, `{name, description, body, when_to_use}` writes a paired skill in the same call. All or nothing.

## The script

1. Read one JSON object from stdin. It fits `args_schema`.
2. Print one JSON line on stdout: `{"ok": true, "text": "result"}`. On failure: `{"ok": false, "text": "why"}`.
3. Keep the result short. Write large output to a file and return its path in `files`.
4. TypeScript runs with Bun and needs no install. Bash on Windows needs Git for Windows. Python needs Python 3 or uv. If the interpreter is missing, the run says what to install. Prefer TypeScript when the person is unsure.

TypeScript example:

```ts
const args = JSON.parse(await Bun.stdin.text()) as { path: string };
const text = await Bun.file(args.path).text();
console.log(JSON.stringify({ ok: true, text: String(text.split("\n").length) }));
```

## Pair a skill

A skill says when to use the tool. Pass `skill` on create, or call `skill_write` with `tools`. Write the skill body in short sentences. Open with one line of context.

## Limits to tell the person

- The script runs with the person's rights. `permissions` is a label, not a sandbox.
- A project tool asks for approval on a new machine and after each change.
- Never put a secret in the source. List its variable name in `env`.

## Check

1. Call `tool_run` with a sample `args`. Read the result.
2. Call `tool_read` `list`. The state must be `active`.
3. A tool that does not run: read the reason in the result. A changed file on disk gives `failed`.

Reference: `docs/SCRIPT_TOOLS.md`, `docs/SCRIPT_RUNNER.md`.
