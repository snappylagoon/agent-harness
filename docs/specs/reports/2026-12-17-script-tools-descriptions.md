# Script tools: the descriptions of tool_read, tool_write and tool_run

Status: Built. No benchmark was run: the three tools are new, so no earlier text changed and no row of `tests/guards/evidence-gate.json` is touched. A benchmark of the wording is still open.

## Context

The script tools plugin ([SCRIPT_TOOLS.md](../../SCRIPT_TOOLS.md)) adds three fixed tools. The text the model reads for each one is below. The source of truth is `packages/plugin-script-tools/src/Tools.ts`.

## The descriptions

`tool_read`: Read the script tools: scripts the user or the project keeps as tools. `op`: `list` (every tool with scope, state, access and trust), `get` (the manifest and the source of the tool `name`).

`tool_write`: Write script tools. A person approves every call. `op`: `create` (a new tool from `name`, `manifest` and the entry text `source`; `scope` is `user` (default) or `project`; a name of a built-in or MCP tool is refused), `update` (replace a tool; the version goes up and a project tool needs a new approval to run), `disable` and `enable` (hide or offer a tool, its files stay), `delete` (remove its folder). A written tool is usable at once with tool_run and is offered as its own tool from the next turn.

`tool_run`: Run the script tool `name` with `args` (an object that fits the tool's args_schema). A person is asked before every run. A disabled tool, a tool whose files changed on disk and arguments that do not fit are refused with the reason.

Each tool offered as `script___<name>` has the description of its own manifest, written by the model that created the tool.
