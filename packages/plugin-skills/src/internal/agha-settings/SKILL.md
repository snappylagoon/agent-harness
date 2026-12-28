---
name: agha-settings
description: Changes agha's own settings with the settings_read and settings_write tools. Creates, edits and deletes agents, and changes this chat's title, model, reasoning, harness, folders and Council members.
when_to_use: The person asks to create or change an agent (such as an orchestrator or a reviewer), or to change a setting of this chat or of agha.
loading: on_demand
allowed-tools: settings_read settings_write
---
# agha settings

Every call is about this chat or the whole engine, never another chat.

1. Call `settings_read` with no `method` to see what can be read and written.
2. Before a write, call `settings_read` with the method and `describe: true`, and read the current value.
3. Say in one line what will change, then call `settings_write`. The person approves each call.
4. Read the value again and report what you saw.

## Where each setting is

| Setting | Read | Write |
| --- | --- | --- |
| Agents | `agents.list`, `agents.get` | `agents.save`, `agents.delete` |
| Chat title, model, reasoning | `sessions.get`, `models.list` | `sessions.update` with `title` or `labels.model` (`<provider>:<model>`), `labels.reasoning` |
| Chat harness | `sessions.settings.get` | `sessions.settings.update` with `config.harness` |
| Chat folders | `session.folders.list` | `session.folders.add` (ask access), `session.folders.remove` |
| Council members (in a Council chat only) | `plugin_data.get` | `commands.run` with `command: "council:configure"`, `arguments.roster` as JSON text |

Other tools own these: skills (`agha-add-skill`), models and providers (`agha-edit-models`), operation prompts (`agha-edit-prompts`), MCP servers (`agha-add-mcp`), script tools (`agha-add-tool`), UI plugins (`agha-ui-plugin`). A setting in neither place cannot be changed from a chat yet: say so and name the Settings tab.

## A new agent

Give `agents.save` the file as `yaml`:

```yaml
version: 1
agent: dispatcher
description: Delegates every request to sub-agents and reports their results
instructions: |
  Delegate all real work to a sub-agent. Give each one a self-contained brief.
tools:
  enabled: [agent_message, agent_session, ask_user_question]
delegates: [assistant]
```

`delegates` names the agents it may start. The new agent is picked in the New session menu; this chat keeps its own agent. To edit, pass `agent_id` and the `expected_revision` you read.

## Blocked

Permission and auto-approve levels, an agent's `approvals` (an agent that has them cannot be edited at all), `instructionsFile`, `deny_commands`, `shell_profile`, `browser_profile` and `computer_profile`, full folder access, approvals, tokens and secrets. Do not look for another way: tell the person where to change it.
