# Settings tools

`settings_read` and `settings_write` let an agent read and change settings from a chat. The API server registers them (`apps/agent-harness-api/src/SettingsTools.ts`), so a host with no server does not offer them. Each call goes through the API dispatcher with the chat's person as the caller, so params and errors are those of [the protocol](PROTOCOL.md). Only a person who administers the engine can use them. The skill `agha-settings` says when to use them.

## What they reach

| Setting | Methods |
| --- | --- |
| Agents | `agents.list`, `agents.get`, `agents.export`, `agents.save`, `agents.delete` |
| This chat: title, model, reasoning | `sessions.get`, `sessions.update`, `models.list` |
| This chat: harness | `sessions.settings.get`, `sessions.settings.update` |
| This chat: folders | `session.folders.list`, `session.folders.add`, `session.folders.remove` |
| This chat, when it is a Council: members | `plugin_data.get` (the roster only), `commands.run` (`council:configure` only) |
| Catalogues | `skills.list`, `tools.list`, `workspace.folders.list` |

The other Settings tabs, and the preferences the app keeps in its window (theme, Experimental switches, voice and computer preferences), are not reachable yet.

## Safety

A write asks a person before every call in manual permission mode, also under auto-approve. A permission rule, the `auto` mode, bypass permissions and an autonomous run can still let it through, as for every tool. So what the model must never change is refused in the code: permission and auto-approve levels, any edit of an agent that has `approvals`, setting an agent's `approvals`, `instructionsFile`, `deny_commands`, `shell_profile`, `browser_profile` and `computer_profile` (also by deleting an agent that sets one), a new agent name that is already taken (a user file would replace the shipped agent), full folder access, the folder library, and every method that is not in the table.

A call acts with the full API rights of the chat's person, not with the scopes of the token that started the turn. Changing the harness of a chat also changes which tool and approval rules apply.

Tests: `tests/api/SettingsTools.test.ts`.
