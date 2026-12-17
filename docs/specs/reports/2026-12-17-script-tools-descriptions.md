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

Live proof: not recorded in this report yet.
