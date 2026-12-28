# MCP servers

An MCP server gives the model tools: a documentation search, an issue tracker, a file system. The `mcp-servers` plugin (`plugins/mcp`) declares the servers, connects them, and puts each one's tools in the `tools` registry as `<server>___<tool>` (`docs___search`), where the permission rules, the enabled list and the approvals treat them like any other tool. The client underneath is `McpRuntime` (`packages/agent/src/tools/Mcp.ts`: HTTP, a process on stdin and stdout, or in memory; timeouts; `tools/list_changed`). Only tools are used: an MCP server's resources and prompts are not.

Where a server comes from:

| Origin | Declared by | Starts | Can a person remove it |
|---|---|---|---|
| `config` | the `servers` option of the plugin's row in the plugins file | when the plugin starts | no: disconnect it, or edit the file |
| `user` | a person, in Settings, `/mcp:connect` or `mcp.servers.connect` (http only), or the model's `mcp_install` after a person approves the call (http, or a command) | when connected, and again after a restart | yes |
| `bundle:<name>` | a plugin bundle's `.mcp.json` or `mcpServers` ([MARKETPLACE.md](MARKETPLACE.md)) | **off** until a person connects it | no: it goes with the bundle |

## Configuration

```yaml
  - id: mcp
    module: "@agent-harness/plugin-mcp/Servers"
    options:
      stateDir: ./data/mcp                 # where the servers a person connects, and their on/off choices, are kept (mcp-servers.json)
      servers:
        docs:                              # an http server: a URL and headers
          url: https://mcp.docs.example.com/mcp
          headers: { Authorization: "Bearer secret:env:DOCS_TOKEN", X-Org: acme }
        files:                             # a server started with a command
          command: npx
          args: ["-y", "@modelcontextprotocol/server-filesystem", "/work"]
          env: { LOG_LEVEL: info }
        notes: { url: https://notes.example.com/mcp, enabled: false, trustAnnotations: true }
      policy:                              # what a person may connect (the servers above are the operator's own)
        allowedUrls: ["https://*.example.com/*"]
        blockedUrls: []
        allowInsecure: false
```

The desktop app's engine mounts it (`apps/agent-harness-api/resources/plugins.desktop.yaml`, `stateDir: ./mcp` in the app data folder) with no server declared: a person adds them in Settings. Mount it **before** `bundles-directory`, so a bundle's servers have a manager to go to. A server has an id (lowercase words joined by single hyphens: its tools are `<id>___<tool>`), a transport, and these options: `enabled` (default true), `trustAnnotations` (default false), `loading` (`on_demand` by default), `timeoutSeconds`, `cwd` (a command's folder). `autoConnect: false` declares the servers and connects none.

### Loading: `always` or `on_demand`

Each server has a `loading` option. `on_demand` (the default) keeps the server's tools out of the model's request until it loads them; `always` sends them every request. The model sees a stored catalog message (the on-demand servers and their tools, `name: first line`, sorted; appended only when its text changes, so it does not move the cached prefix) and two always-on read tools: `list_mcps` (`{ server? }`: the servers with status, loading, tool count and loaded count, or one server's tools without schemas) and `load_tools` (`{ server?, tools[] }`: all or nothing, checked against the catalog, the enabled list and the permission rules; the tools are in the next pass). The loaded set only grows and is read back from the transcript, so it survives a resume: it is the stored `tools_loaded` records, the names a succeeded `load_tools` answered with, and every tool the history calls (so a tool whose record a window cut, or whose server was switched to `on_demand` mid-session, stays declared while its call is in the history). It is not trimmed at compaction. A server's `loading` choice is forgotten when the server is removed, so one added again under the same id starts `on_demand`. The stored catalog message is stored again when the message it was anchored to is hidden by a summary or cut by a window. A person's choice is kept in `mcp-servers.json` (`McpService.setLoading`), made in Settings (the loading toggle of each server) or in the tools modal (the toggle on each server's chip of the strip) with `mcp.servers.set_loading`; it applies from the next turn. **The per-request check** (`operations.catalogue.enabled`: true, the default, or false) runs the `catalogue.select` operation once per turn, before the first model call, over the tools and skills not loaded yet: the tools it picks are loaded (the checks of `load_tools`), the skills it picks are only named with their description in a stored note (the model loads one with `skills`); it makes no call when nothing is unloaded, and its model is `operations.catalogue.model` (else `operations.model`). See docs/AGENT_LOOP.md, section 2. Code: `packages/agent/src/Catalog.ts`, `default/nodes/CatalogCheck.ts`; plan: [specs/LAZY_CATALOG_PLAN.md](specs/LAZY_CATALOG_PLAN.md).

### Secrets are never in the file

A header or environment variable whose name says it carries a secret (authorization, token, key, secret, password, cookie, credential) must be a **secret reference**, not the value: `secret:env:DOCS_TOKEN` (docs/SECRETS.md). The engine resolves it when the server connects, through the `secrets` seam when it is mounted, else from the process environment. A value written in the file is refused (`mcp_server_invalid`), and a URL with a user or password in it is refused. A bundle writes the same thing as `"${GITHUB_TOKEN}"`, which is read as that reference. What the engine shows of a server (the list, the commands, the settings screen) is where it points (the URL without credentials or query, or the command), never a header, a variable or a token.

### Approvals

A tool is `read` only when its server says it only reads (a read-only hint) **and** `trustAnnotations` is on for it. Otherwise it is `unknown`, which the permission modes treat as a write: it is asked about. The permission rules name tools by pattern, so `allow: ["docs___search"]` or `deny: ["files___*"]` work as for any tool.

### The model installs a server: `mcp_install`

The plugin gives the model a tool, `mcp_install` (`plugins/mcp/src/Install.ts`; `installTool: false` leaves it out). It connects a server by `url` (with `token_env`, the **name** of an environment variable for a bearer token) or by `command` and `args` (with `env`, whose secret values are `secret:env:NAME`), with an `id` and optionally `trust_read_only`. It is a write tool that **asks every call**: no folder access and no allow rule of its own covers it, and only the session's Full access (or Auto decide, when its check lets the call through) runs it unasked, because the person chose that for the session. Otherwise the person sees the id and the exact command or URL before it runs, which is why a command is allowed here though Settings and `/mcp:connect` never take one. What it makes is a server of the person's, the same as one connected in Settings: listed there with its tools, removable, and kept in `stateDir` (a command server is kept with its command, arguments, the references in `env` and `cwd`, never a value), so it is back after a restart. The same checks hold: the id's grammar, a secret written as its value refused, a URL with credentials refused, the `policy` for an http server. A server that does not start stays declared as `failed` and the tool says why (`mcp_connect_failed`). The result lists the tools it gave, `<id>___<tool>`.

### What a person may connect

A person (Settings, `/mcp:connect`, `mcp.servers.connect`) may connect an **http** server, never a command: a command starts a process, so it is declared by the operator (the plugins file) or shipped by a bundle. The policy narrows it further: `allowedUrls` (patterns over `origin + path`, `*` is any run of characters; unset, any https URL and http to this machine), `blockedUrls` (wins), `allowInsecure` (plain http to another machine, off by default because a token would cross the network in clear).

## Session servers

A client can bring its own MCP servers for one session: an editor that talks ACP (`agha acp`, docs/ACP.md) lists them in `session/new`. They go through `mcp.session_servers.attach` (`POST /api/v1/harness/sessions/{session_id}/mcp-servers`, `{ servers: [{ name, url?, headers?, command?, args?, env?, cwd? }] }`, exactly one of `url` or `command` for each, at most 16) and leave through `mcp.session_servers.detach` (`DELETE` on the same route; answers the ids removed). Scope `sessions:write` (not `config:admin`): the caller must be able to see the session (`session_not_found` otherwise). In the host: `attachSessionMcpServers`, `detachSessionMcpServers`; in the plugin: `McpService.attachSession` and `detachSession`.

- **Origin and id.** The origin is `session:<session id>`. The id is `acp-<last 8 letters or digits of the session id>-<name>` (the name lowercased, runs of other characters made one hyphen, 1 to 32 characters), so it cannot clash with a configured, bundle or personal server; its tools are `<id>___<tool>`. A name that cannot be mapped is `mcp_server_invalid`; a name given twice, or already attached to the session, is `mcp_server_exists`. All servers are checked first: one that is invalid declares none.
- **Not kept.** A session server is not written to `mcp-servers.json`, has no history (`mcp_server` versions record only a person's servers), and cannot be removed with `mcp.servers.remove` (refused: it is not a person's). It lives until detach, until the session is deleted (`deleteSession` detaches it), or until the host stops.
- **Checks.** The same spec checks as for a person (id, URL, no credentials in the URL, a command). The policy of URLs (`allowedUrls`, plain http) is not applied, and a header or an environment variable that looks like a secret may be the value: the client runs its own machine and gives them for its own session, and a command is allowed for the same reason. The values are held for the session and never shown, logged or recorded: a view carries only the target (the URL without query, or the command).
- **Failure.** A server that does not connect stays `failed` for the session, with the reason in its view; the attach still answers, with one view per server.
- **Visibility (limitation).** Tools are registered once, in the global `tools` registry, so while a session's servers are attached their tools are in the registry that every session draws on: the per-session enabled list can name them, but nothing hides them from another session. An agent bound with an `mcp` list (`BoundAgent`) does not see them, because they are not in its list. The ids carry the session, and the tools are removed on detach.

## Settings

The **MCP servers** tab of the Settings screen (for a token that holds `config:admin`, like the Doctor and Sessions tabs) lists each server with its state (connected, connecting, failed with the reason, not connected), its transport, where it was declared, where it points, and its tools with whether each is read-only. The toolbar has a Refresh button that reads the list from the engine again (`mcp.servers.list`; a plugins file edited since the engine started is not re-read). A server has a Connect or Disconnect button; one added there has Remove (after a confirmation). **Connect a server** takes a name, an address, optionally the **name of an environment variable** that holds a bearer token on the engine's machine (never the token), and whether to run the tools the server marks read-only without asking. What the engine refuses is shown as it says it. On an engine with no `mcp-servers` plugin the tab says what to add.

A person's choice to connect or disconnect a server declared elsewhere (the plugins file, a bundle) is kept in `stateDir`, so it holds after a restart.

## Commands

| Command | Does |
|---|---|
| `/mcp:list` | The servers, their state and tool counts |
| `/mcp:tools [server]` | The tools, with `read`, `write` or `unknown` |
| `/mcp:connect <server> [url] [token_env]` | Connect a declared server by its id, or a new one by URL; `token_env` names a variable (asks to confirm) |
| `/mcp:disconnect <server>` | Its tools leave the registry; it stays declared |
| `/mcp:remove <server>` | Forget a server a person connected |

They are action commands for someone who may administer the session; a refusal is a message with its code.

## Protocol

Each server is also a derived tool group, `mcp:<server>` (docs/TOOL_GROUPS.md): `tool_groups.list` answers its tools, how many are enabled in a session and their tokens, and a custom group may name its tools with a pattern such as `docs___*`.

`mcp.servers.list`, `mcp.servers.connect`, `mcp.servers.disconnect`, `mcp.servers.set_loading` (`PATCH /api/v1/harness/mcp/servers/{server_id}`, `{ loading: always | on_demand }`, answers the server; the server view carries `loading`), `mcp.servers.remove` (answers `version`, the tombstone; docs/specs/PROTOCOL_CATALOGUE.md, 4.17; scope `config:admin`). Errors: `mcp_not_configured` (501), `mcp_server_not_found` (404), `mcp_server_exists` (409), `mcp_server_invalid` and `mcp_server_refused` (422), `mcp_connect_failed` (502). A server that does not connect stays declared as `failed` with the reason, so the list shows it. In the host: `listMcpServers`, `connectMcpServer`, `disconnectMcpServer`, `setMcpServerLoading`, `removeMcpServer`; the state is the `mcp` service of the plugin.

## History

The servers a person connected (origin `user`) keep a version history, kind `mcp_server`, key `<id>`, in the generic store ([STORAGE.md](STORAGE.md), `versions.*` methods; readable by a config admin). A server of the plugins file or a bundle has none. A version is written by the `mcp` service when a person connects a server (by URL, by command through `mcp_install`, or an already declared one), disconnects it, sets its `loading`, or removes it; the `mcp/changed` event and the rewrite of `mcp-servers.json` are not versions, and an unchanged spec writes nothing. The recording is best effort, except for a remove.

What a version holds: `kind` (`http` or `stdio`), `target` (the URL without userinfo, query and fragment; or the command line), `headers` and `env`, `headerNames`, `envNames`, `secretRefs`, `enabled`, `loading`, `trustAnnotations`, `timeoutSeconds` and `origin`. **No secret value is stored.** A header or env value stays only when it is a reference (`secret:<scheme>:<name>`, alone or after `Bearer `), or when the header is `Accept`, `Content-Type`, `User-Agent`, `Accept-Language` or `MCP-Protocol-Version`; every other value becomes `<redacted>`. A snapshot that had a value redacted, or a URL whose userinfo or query was dropped, is flagged `redacted`: it can be viewed and compared, not restored (re-enter the value). It is a whitelist, so a server with another literal header is view-only in history. `versions.purge` removes the content of a version saved by mistake.

**A remove records first.** `mcp.servers.remove` and `/mcp:remove` record the current content (when it is not recorded yet) and a tombstone before the server is forgotten. When a store is kept and the record fails, the remove is refused with `version_record_failed` (503) and the server stays; with no store it removes, and `version` in the result is null. The result carries `version` when a tombstone was written.

**Restore** never edits a spec (there is no `mcp.servers.update`: an edit of the URL, the headers, the env or the command of a declared server is not built, so those are changed by removing the server and connecting it again). A restore applies `enabled` and `loading` to a server that exists now, whatever its origin, through the same service methods, and re-declares a removed http server of a person from its last snapshot (the checks and the deployment's policy run again; `mcp_server_exists` when another origin holds the id now). It always writes a new version (`restored_from`, source `restore`). A server started by a command (stdio) is view and compare only, because a command is added only when a person approves it (`mcp_install` asks every call); a redacted snapshot is refused with `version_kind_unsupported`.

## In bundles

A bundle's `.mcp.json` (`{ "mcpServers": { ... } }`, or the map itself) and the `mcpServers` of its manifest (inline, or the path of a file inside the bundle) are read. Each server is declared as `<bundle>-<server>`, **off**, with `${CLAUDE_PLUGIN_ROOT}` filled in as the bundle's folder and a `${NAME}` value read as the reference `secret:env:NAME`. A person turns one on from Settings or `/mcp:connect`, and that choice is kept. `type: sse` is not supported, and a secret written as its value is refused: both are named in `bundles/warned`. `/plugin:inspect` already tells that a bundle ships MCP servers before it is installed.

## Tested against

On 2026-12-04, with the code of that day:

| Server | How | Result |
|---|---|---|
| DeepWiki (`https://mcp.deepwiki.com/mcp`, public, no token) | http | connected in 1.4 s, 3 tools, a real `read_wiki_structure` call answered |
| `@modelcontextprotocol/server-everything` | `npx`, stdio, on Windows | connected in 10 s, 16 tools, `echo` answered |

On 2026-12-07, in the desktop app (WebView2) with GLM 5.3 on Bedrock, the model installed two servers with `mcp_install`, each after one approval, and used them: `obsidian-mcp` (`npx -y obsidian-mcp <vault>`, 12 tools, answered from a vault's notes) and `@modelcontextprotocol/server-github` (`npx -y`, 26 tools, its token the reference `secret:env:GITHUB_PERSONAL_ACCESS_TOKEN`, `get_file_contents` read `cli/cli`'s README). Settings > MCP servers showed both connected, as stdio, added here.

**Schemas that name their draft.** A server's tool schemas say which JSON Schema draft they are (`$schema`), and the newer servers (`obsidian-mcp` 2.0.1, built with zod 4) say 2020-12 for the input and for the result they declare (`outputSchema`, with `$defs` and `$ref` into them). The registry runtime (`plugins/agent/src/Tools.ts`) checks a call's input against the tool's schema before the tool runs, with a checker per draft (draft-07 when none is named, 2019-09, 2020-12). Before 2026-12-07 it had only a draft-07 checker, which threw `no schema with key or ref "https://json-schema.org/draft/2020-12/schema"` on such a tool, so **every call of such a server failed** while the server itself answered fine. A schema that cannot be used (an unknown draft, a `$ref` to nothing) now fails the call as `bad_schema`, which says the tool is at fault, and the tool is not run. In the desktop app with Claude Haiku 5.5 and Full access, the model then installed `obsidian-mcp` and used it: listed the vault, searched it, read a note, created a note and moved it. `@bitbonsai/mcpvault` (declares draft-07 schemas) worked all along.

All their tools were `unknown` (nothing was trusted), so each would be asked about. The tests (`tests/mcp`) use the SDK's own server over HTTP on this machine, as a process started with a command, and in memory.

## Not built

OAuth for remote servers that need it (a token has to be a bearer token in an environment variable), the `sse` transport, MCP resources and prompts, a way to type a token in the app and keep it in the secrets store, and a tool-by-tool allow list per server in the settings screen (the permission rules do it).
