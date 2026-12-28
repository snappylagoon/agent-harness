# agent-harness

A TypeScript library, on Bun, for running agents: a loop over a model and tools, sessions kept in a database, several
harnesses behind one port, and a plugin system on [Cordis](https://github.com/cordiverse/cordis) that makes everything
swappable and hot-reloadable. Other repos can import the packages and bring their own CLI or API; this repository also includes a desktop app.

This page is the short version. Each section ends with a link to the full document.

## Run the desktop app

From the repository root:

```powershell
bun run app:desktop
```

This prepares the workspace, rebuilds the backend and launches the desktop app.
See [the desktop guide](docs/APP.md) for prerequisites, provider credentials and troubleshooting.

| I want to understand | Short version below | Full document |
|---|---|---|
| How one turn runs | [The agent loop](#the-agent-loop) | [docs/AGENT_LOOP.md](docs/AGENT_LOOP.md) |
| Who runs the loop | [Harnesses](#harnesses) | [docs/HARNESSES.md](docs/HARNESSES.md) |
| How a conversation is kept | [Agent sessions](#agent-sessions) | [docs/AGENT_SESSIONS.md](docs/AGENT_SESSIONS.md) |
| How everything plugs in | [The plugin system](#the-plugin-system) | [docs/CORDIS_PLUGIN_SYSTEM.md](docs/CORDIS_PLUGIN_SYSTEM.md) |
| Where a setting comes from | - | [docs/CONFIGURATION.md](docs/CONFIGURATION.md), [docs/GETTING_STARTED.md](docs/GETTING_STARTED.md) |
| Review the sessions services, the drain and the tools plugin in a day | - | [docs/REVIEW_GUIDE.md](docs/REVIEW_GUIDE.md) |
| Attachments and file ingestion (proposed) | - | [docs/specs/FILES_AND_INGESTION_PLAN.md](docs/specs/FILES_AND_INGESTION_PLAN.md) |

## The whole thing in one picture

```mermaid
flowchart LR
  caller["Your app: CLI or API"] --> sessions["Sessions<br/>packages/sessions"]
  sessions --> harness{"Harness"}
  harness --> own["agent-harness<br/>our own loop"]
  harness --> cli["claude_code / pi / codex<br/>CLI harnesses"]
  own --> model["Model<br/>Bedrock, Ollama, ..."]
  cli --> gateway["Model gateway"] --> model
  own --> tools["Tools and skills"]
  sessions --> storage[("Storage<br/>libSQL, SQLite, PostgreSQL")]
  kernel["Cordis kernel<br/>plugins from config"] -. mounts .-> sessions
  kernel -. mounts .-> harness
  kernel -. mounts .-> model
  kernel -. mounts .-> tools
  kernel -. mounts .-> storage
```

## The agent loop

A turn is a walk over a graph of nodes. `agent.request()` returns a run at once; nothing happens until you await it or
iterate its events. The graph, not the nodes, enforces the rules: a budget check before every model call, cancel checks,
steering at the boundaries, and every open tool call answered before the turn ends.

```mermaid
stateDiagram-v2
  [*] --> Generate
  Generate --> Approval: model asked for tools
  Generate --> Done: final answer
  Approval --> RunTools: allowed
  Approval --> Suspended: waiting for a person
  RunTools --> Generate: results go back to the model
  Generate --> Recover: model call failed
  Recover --> Generate: retried
  Recover --> Failed: gave up
  Generate --> Summarize: context too large
  Summarize --> Generate
  Generate --> Canceled: cancel()
  Done --> [*]
  Failed --> [*]
  Canceled --> [*]
  Suspended --> [*]
```

- **Events:** every step reports a typed event (`model.delta`, `model.generated`, `tool.result`, and so on). Commit events must be
  accepted by the store or the run throws.
- **Streaming:** the loop streams by default (`stream` defaults to `true`). The fake provider used in most tests yields only the final
  generation, so those tests take the stream path but see no `model.delta` chunks. Chunked streaming is covered by the codec and
  gateway features and by the live examples.
- **Ends:** a turn ends `completed`, `exhausted`, `failed` or `canceled`, or stops `suspended`.

Full detail: [docs/AGENT_LOOP.md](docs/AGENT_LOOP.md), and [docs/COMPACTION.md](docs/COMPACTION.md) for the summarize node.

## Harnesses

A harness is whatever runs the loop of one turn. Our own is the default. The others wrap a CLI and translate what it does
into the same events, so subscribers cannot tell which one ran.

```mermaid
flowchart TD
  req["Turn request<br/>harness id"] --> router{"HarnessRouter"}
  router -->|agent-harness| own["Own graph<br/>full control"]
  router -->|claude_code| cc["CliHarness + Claude Code binding"]
  router -->|pi| pi["CliHarness + Pi binding"]
  router -->|codex| cx["CliHarness + Codex binding"]
  router -->|unknown id| err["Error, never a silent fallback"]
  cc --> gw["Model gateway<br/>Anthropic / OpenAI formats"]
  cx --> gw
  gw --> client["Our model client"]
  own --> client
  pi --> client
```

```mermaid
stateDiagram-v2
  [*] --> Preflight
  Preflight --> Failed: CLI missing, unsupported or no approver
  Preflight --> Starting: checks pass
  Starting --> Running: scratch dir, gateway and tool host up, process spawned
  Running --> AwaitingPerson: CLI asks approval
  AwaitingPerson --> Running: person answers
  Running --> Canceled: stop kills the process tree
  Running --> TimedOut: deadline reached
  Running --> Exited: process ends
  TimedOut --> Exited
  Exited --> Finished: result, usage and records written
  Failed --> [*]
  Canceled --> [*]
  Finished --> [*]
```

> **Experimental** ([docs/EXPERIMENTAL.md](docs/EXPERIMENTAL.md)): the model gateway and the `pi` and `codex` harnesses. `config/plugins.yaml` mounts only the own loop and `claude_code`; the other two are opt in (`config/plugins.experimental.yaml`) and `doctor` warns when one is loaded.

The gateway lets Claude Code and Codex run on any model we have: it takes their vendor wire format, calls our own client, and
translates the stream back. Whether each harness was run for real or only against a stub is in the comparison table in the full
document.

Full detail: [docs/HARNESSES.md](docs/HARNESSES.md), and [docs/MODEL_GATEWAY.md](docs/MODEL_GATEWAY.md) for the codecs.

## Agent sessions

A session is one conversation with an owner and a tenant. A turn is written before the loop runs and closed once. Every loop
event is committed as its own transaction, so a process that dies leaves rows that say how far it got.

```mermaid
stateDiagram-v2
  [*] --> active: createSession
  active --> suspended: a turn waits for a person
  suspended --> active: answered, expired or canceled
  active --> closed: updateSession closed
  closed --> active: updateSession active
```


A delegate runs as a child session. When a child needs approval, the ask travels up to the origin session, which answers it.

```mermaid
sequenceDiagram
  participant Child as Child session
  participant Store as Storage
  participant Origin as Origin session
  participant Person as Person
  Child->>Store: store approval ask
  Store-->>Origin: ask visible at the root
  Origin->>Person: approval_requested
  Person->>Origin: allow or deny
  Origin->>Store: record answer
  Store-->>Child: child resumes
```

- **Storage:** sessions talk to storage only through ports (`ISessionUnitOfWork` and repositories). MikroORM over libSQL is the
  default; SQLite and PostgreSQL are separate packages.
- **Access:** a port (`IAccessPolicy`), owner-only by default.
- **Derived data:** the trace, summaries and memory facts are projections. They are never the source of truth.

Full detail: [docs/AGENT_SESSIONS.md](docs/AGENT_SESSIONS.md), [docs/JOBS_AND_SUBAGENT_SESSIONS.md](docs/JOBS_AND_SUBAGENT_SESSIONS.md),
[docs/STORAGE.md](docs/STORAGE.md), [docs/MEMORY.md](docs/MEMORY.md). A program that builds on these imports the host, which boots the
kernel, builds the session environment from the registries and seams and runs the background loops: [docs/HOST.md](docs/HOST.md).

## The plugin system

A deployment is a list of rows in `config/plugins.yaml`. Each row mounts one plugin: a model catalogue, a provider, a harness, a
tool set, a skill directory, the storage, the clock. Many-to-one things (models, tools) are registries that plugins add entries
to. One-of-a-kind things (storage, clock) are single-provider seams.

The models themselves are not in the code: `config/model_labs.yaml` holds the labs and their model cards, `config/model_providers.yaml` the
providers and the offerings (with prices), both edited by hand or imported (`examples/ImportOpenRouter.ts`). See [docs/MODELS.md](docs/MODELS.md).

```mermaid
flowchart LR
  yaml["config/plugins.yaml"] --> loader["Cordis loader"]
  loader --> p1["plugin-models"]
  loader --> p2["plugin-providers"]
  loader --> p3["plugin-harnesses"]
  loader --> p4["plugin-tools / skills"]
  loader --> p5["plugin-storage"]
  p1 --> reg["Registries<br/>models, providers,<br/>harnesses, tools, skills"]
  p2 --> reg
  p3 --> reg
  p4 --> reg
  p5 --> seam["Seams<br/>storage, clock"]
```

Editing a plugin's source swaps it live, and a bad edit rolls back to the old one.

```mermaid
stateDiagram-v2
  [*] --> Mounted: row loaded
  Mounted --> Building: source changed
  Building --> Mounted: new bundle mounted, old one removed
  Building --> RolledBack: build, load or mount failed
  RolledBack --> Mounted: old plugin keeps running
  Mounted --> Disposed: row removed
  Disposed --> [*]
```

A reload bundles the plugin with `Bun.build` (kernel kept external), evaluates the bundle from text so Bun's module cache does
not keep the old code, and then sweeps stale bundles and runs the garbage collector. Bun never evicts old modules, so a process
should be recycled after a few hundred swaps. Plugins are full-trust, in-process code, and reload was measured on Windows only.

Full detail: [docs/CORDIS_PLUGIN_SYSTEM.md](docs/CORDIS_PLUGIN_SYSTEM.md), [docs/PLUGINS.md](docs/PLUGINS.md),
[docs/RELOAD.md](docs/RELOAD.md), [docs/PACKAGES.md](docs/PACKAGES.md), [docs/PUBLIC_API.md](docs/PUBLIC_API.md) (the public entries, and how a consumer pinned to a commit reads the changelog).

## Packages

```
core ← agent (loop, tools, skills) ← { harnesses, sessions } ← storage ← storage-mikro-{libsql,sqlite,postgres}
kernel (independent)                  plugin-* mount each of the above
```

The repository is a Bun workspace over `packages/*`, `apps/*`, `sdks/*`, `plugins/*` and `tooling/*`: engine libraries and the
official plugin packages live under `packages/` for now, composition roots under `apps/`, the public SDKs (`client-sdk`, `plugin-sdk`,
`ui-sdk`) under `sdks/`, and `plugin-lint` under `tooling/`.

## Testing

Behaviour is tested as Gherkin features plus step files under `tests/bdd`; a few unit tests (`tests/core`, `tests/agent`, `tests/sessions`) keep the crucial rules of core, the agent and sessions. Both run with `bun test`. Live tests (Bedrock profile
`root-dev`, Ollama) are gated by `LIVE=1`. See [docs/TESTING.md](docs/TESTING.md).

```
bun install
bun test
```

## License

Agent Harness is available under the [MIT License](LICENSE).
