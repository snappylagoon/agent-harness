---
name: agha-add-mcp
description: Explains how to add an MCP server to the agent-harness, from the Settings tab, a slash command, the plugins file, or a plugin bundle, and how its tools are approved.
when_to_use: The person asks to add, connect, remove, debug or secure an MCP server, or asks why an MCP tool is missing, asks for approval, or fails to connect.
loading: on_demand
---
# Adding an MCP server to the agent-harness

Full reference: `docs/MCP.md`. Plugin: `mcp-servers` (`packages/plugin-mcp`). Server tools join the registry as `<server>___<tool>` (three underscores).

## Pick the route

**To add, install or connect an MCP server, call your `mcp_install` tool.** It handles an http server (`url`, with `token_env`) and a command server (`command` and `args`, such as `npx` with `-y` and the package). It asks the person to approve exactly what will run. The server connects at once, shows in Settings > MCP servers, and is kept for the next start. Do not edit a plugins file for this: a running app never rereads it (copied at build), so the server would not appear.

| Route | Transport | Who | Kept |
|---|---|---|---|
| **`mcp_install`, your own tool (use this one)** | http, or a command (stdio) | you, after the person approves the call | `stateDir`; reconnects after a restart |
| Settings > MCP servers > Add server, `/mcp:connect <server> [url] [token_env]`, or `mcp.servers.connect` | http only | a person with `config:admin` | `stateDir`; reconnects after a restart |
| The `servers` option of the `mcp` row in the plugins file (`config/plugins.desktop.yaml`, `config/plugins.yaml`) | http, or a command (stdio) | the operator | the file |
| A bundle's `.mcp.json` | as written | the bundle author | off until a person connects it |

Settings and `/mcp:connect` take only http: a person typing a command there is never offered it. A command server comes through `mcp_install` (the person sees and approves the command) or the operator's plugins file, which needs an app rebuild and restart.

## Declare one in the plugins file (operator's route, not yours)

For a deployment's fixed servers. Read at engine start: the desktop app copies the file at build (`bun run app:sidecar`), so an edit shows only after rebuild and restart.

```yaml
  - id: mcp
    module: "@agent-harness/plugin-mcp/Servers"
    options:
      stateDir: ./mcp
      servers:
        docs:
          url: https://mcp.docs.example.com/mcp
          headers: { Authorization: "Bearer secret:env:DOCS_TOKEN" }
        files:
          command: npx
          args: ["-y", "@modelcontextprotocol/server-filesystem", "/work"]
```

- Server id: lowercase words joined by single hyphens.
- Options per server: `enabled` (default true), `trustAnnotations` (default false), `timeoutSeconds`, `cwd`. `autoConnect: false` declares the servers and connects none.
- Mount the `mcp` row **before** the `bundles` row.
- `policy` limits what a person may connect: `allowedUrls`, `blockedUrls` (wins), `allowInsecure` (plain http to another machine; off by default).

## Secrets

Never write a token. A header or environment variable named like a secret (authorization, token, key, secret, password, cookie, credential) must be `secret:env:NAME`, resolved at connect. A plain value is refused (`mcp_server_invalid`), as is a URL with a user or password. In a bundle write `"${NAME}"`. In the app form give the **name** of an environment variable on the engine's machine.

Ask for the variable name, never the token. Never print one.

## Approvals

A tool is `read` only when the server marks it read-only **and** `trustAnnotations` is on for it. Else it is `unknown` and asked about like a write. Turn `trustAnnotations` on only for a server the person trusts. Permission rules match by pattern: `allow: ["docs___search"]`, `deny: ["files___*"]`.

## Check it

- Settings > MCP servers (operator only) shows state, the reason a connection failed, address and tools. Or `/mcp:list` and `/mcp:tools [server]`.
- Errors: `mcp_not_configured` (no `mcp` row), `mcp_server_not_found`, `mcp_server_exists`, `mcp_server_invalid`, `mcp_server_refused` (policy), `mcp_connect_failed`.
- A failing server stays declared as `failed`. Disconnect keeps it declared; Remove forgets only a server a person added.
- Not built: OAuth, the `sse` transport, MCP resources and prompts, typing a token in the app.

## Tests

`tests/mcp/` (the SDK's own server over local HTTP, a command, and in memory). If you changed `docs/`, run `bun run docs:check`.
