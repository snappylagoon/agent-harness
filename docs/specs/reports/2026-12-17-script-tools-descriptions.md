# Script tools: the descriptions of tool_read, tool_write and tool_run

Status: Built. No benchmark was run: the three tools are new, so no earlier text changed and no row of `tests/guards/evidence-gate.json` is touched. A benchmark of the wording is still open.

## Context

The script tools plugin ([SCRIPT_TOOLS.md](../../SCRIPT_TOOLS.md)) adds three fixed tools. The text the model reads for each one is below. The source of truth is `packages/plugin-script-tools/src/Tools.ts`.

## The descriptions

`tool_read`: Read the script tools: scripts the user or the project keeps as tools. `op`: `list` (every tool with scope, state, access and trust), `get` (the manifest and the source of the tool `name`).

`tool_write`: Write script tools. A person approves every call. `op`: `create` (a new tool from `name`, `manifest` and the entry text `source`; `scope` is `user` (default) or `project`; a name of a built-in or MCP tool is refused), `update` (replace a tool; the version goes up and a project tool needs a new approval to run), `disable` and `enable` (hide or offer a tool, its files stay), `delete` (remove its folder). A written tool is usable at once with tool_run and is offered as its own tool from the next turn.

`tool_run`: Run the script tool `name` with `args` (an object that fits the tool's args_schema). A person is asked before every run. A disabled tool, a tool whose files changed on disk and arguments that do not fit are refused with the reason.

Each tool offered as `script___<name>` has the description of its own manifest, written by the model that created the tool.

## The changed `skill_write` description

`skill_write` (plugin `skills-authored`) now says that `files` attach to the skill, that `tools` (`{name, manifest, source}` each, as in `tool_write`) writes script tools with the skill on create, all or nothing, and that `delete` leaves the linked tools in place with their link cleared. The source is `packages/plugin-skills/src/Authored.ts`. `skill_write` has no row in `tests/guards/evidence-gate.json`, so no hash changed.

## The internal skill

`config/skills/agha-add-tool/SKILL.md` is a new on-demand skill. It is loaded only when the model asks for it. It is not in the system prompt, which is unchanged.

## What was and was not benchmarked

- Nothing was benchmarked. No model was asked to choose between the old and the new wording.
- The unit tests prove the schemas and the behavior, not that a model picks the right tool.
- A live proof with a model profile is a separate step; its result is not stated here unless a line below says so.

## Live proof (2026-12-17)

Script: `scripts/ScriptToolsLive.ts` (opt-in, in no test and no golden tier). Two modes.

- **Bundle proof** (`bun scripts/ScriptToolsLive.ts --bundle-only`): PASSED, twice. The compiled host (`BuildSidecar --minify --registered-workers` of `Sidecar.ts`) started on a temp data folder and a free port, with a minimal environment and `config/plugins.desktop.yaml`. `plugins.list` held `script-tools`, and `tools.list` held `tool_read`, `tool_write` and `tool_run`. No model, no browser.
- **Live scenario** (Edge through Playwright, model profile `pc-aws-sso`, AWS profile `apex-dev`, model `bedrock-eu:eu.anthropic.claude-haiku-5-5`): NOT COMPLETE. The AWS SSO access token was expired (`expiresAt` 2026-12-17T00:25:43Z). The first turn failed in the host log with `CredentialsProviderError: Token is expired`, so steps 1 to 5 (create tool and skill, next-turn exposure, both call paths, workspace approval, edit on disk) did not run. `aws sso login` was not run, as the rules say. The script now checks the token before the live part and prints `STALE: the AWS SSO token ... is expired` (exit 3).
- What the partial run did show, with screenshots in the temp folders `stl-live-w5e/shots` (`01-chat-opened.png`, `02-first-message-sent.png`): the compiled host, the app dev server and Edge start together; the app opens a session on the host with the Bedrock model listed; a turn starts (`02-first-message-sent.png` shows "Retrying: retrying the model call"). A host with no `AGENT_HARNESS_AGENT_MODEL` answers the turn with `no_agent_source`; the script sets it.
- Not run: no live model proof of script tools exists yet. Run `aws sso login --profile apex-dev`, then `bun scripts/ScriptToolsLive.ts`.
