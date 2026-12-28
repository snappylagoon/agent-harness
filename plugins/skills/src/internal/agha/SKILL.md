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
| Change desktop app source, including the chat or Settings | `agha-edit-ui` |
| Extend the running app with a UI plugin | `agha-ui-plugin` |
| Add a skill, tool, or MCP server | `agha-add-skill`, `agha-add-tool`, or `agha-add-mcp` |
| Change harness core with the candidate tools | `agha-edit-core` |
| Change the model catalogue or operation prompts | `agha-edit-models` or `agha-edit-prompts` |

For each action, use the tool listed by the skill. Call `load_tools` with its exact name when it is not already offered. If the harness exposes `call_loaded_tool`, pass the loaded tool's name and input to it. A denied or unavailable tool does not change the workspace scope or approval rules. Verify the requested result before reporting that the work is done.
