---
name: agha-add-mcp
description: Adds an MCP server to the running app with the mcp_install tool, and explains secrets and tool approvals.
when_to_use: The person asks to add, connect, remove, debug or secure an MCP server, or asks why an MCP tool is missing, asks for approval, or fails to connect.
loading: on_demand
---
Context: the person wants an MCP server in the app. Server tools join the registry as `<server>___<tool>` (three underscores). Reference: `docs/MCP.md`.

## Rule

Call `mcp_install`. The person approves exactly what will run. The server connects at once. It shows in Settings > MCP servers. It is kept after a restart.

- http server: `url`, and `token_env` if it needs a token.
- command server: `command` and `args`, such as `npx -y <package>`.

Do not edit a plugins file. The running app does not reread it.

## Other routes

| Route | Transport | Who |
|---|---|---|
| Settings > MCP servers > Add server, or `/mcp:connect <server> [url] [token_env]` | http | a person with `config:admin` |
| `servers` option of the `mcp` row in `apps/agent-harness-api/resources/plugins.desktop.yaml` | http or command | the operator (rebuild and restart) |
| A bundle's `.mcp.json` | as written | the bundle author (off until connected) |

## Secrets

- Never write or print a token.
- A header or variable named like a secret must be `secret:env:NAME`. A plain value is refused (`mcp_server_invalid`).
- Ask for the variable name. Never ask for the token.

## Approvals

- A tool is `read` only if the server marks it read-only and `trustAnnotations` is on. Else it is asked like a write.
- Turn `trustAnnotations` on only for a trusted server.
- Permission patterns: `allow: ["docs___search"]`, `deny: ["files___*"]`.

## Check

- Settings > MCP servers, or `/mcp:list` and `/mcp:tools [server]`.
- Errors: `mcp_not_configured`, `mcp_server_not_found`, `mcp_server_exists`, `mcp_server_invalid`, `mcp_server_refused`, `mcp_connect_failed`.
- A failing server stays declared as `failed`.
- Not built: OAuth, `sse`, MCP resources and prompts.
