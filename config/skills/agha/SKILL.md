---
name: agha
description: Routes a request to the relevant Agent Harness skills and tools.
loading: inline
---
Identify the result the user wants, the project or workspace it belongs to, and any limits they gave. Ask one focused question if the missing information changes what you can safely do.

Choose the closest skill by name or search with `skills` op `list`. Load its instructions with `skills` op `load` and pass the name as `skill_name` before using its tools. Load a second skill only when the work needs it. Search by the user's goal when the index below has no match.

| Work | Skill |
| --- | --- |
| Read, search, or change workspace files | `agha-shell-files` |
| Create or inspect a project task folder | `agha-worktrees` |
| Delegate independent work or get a separate review | `agha-orchestrator` |
| Answer a question from cited sources | `agha-research` |
| Research with the browser or interact with a visible page | `browser-requests` |
| Use a desktop application | `computer-use` |
| Review code, a diff, or a pull request | `agha-code-review` |
| Track project work items | `task-board` |
| Extend the running app's UI | `agha-ui-plugin` |
| Add a skill, tool, or MCP server | `agha-add-skill`, `agha-add-tool`, or `agha-add-mcp` |
| Edit the product repo, model catalogue, or prompts | `agha-edit-core`, `agha-edit-models`, or `agha-edit-prompts` |

For each action, use the tool listed by the skill. Call `load_tools` with its exact name when it is not already offered. If the harness exposes `call_loaded_tool`, pass the loaded tool's name and input to it. A denied or unavailable tool does not change the workspace scope or approval rules. Verify the requested result before reporting that the work is done.
