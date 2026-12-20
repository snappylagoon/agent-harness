# Getting started

One import, `@agent-harness/host`. Everything below runs offline (a scripted model and a libSQL file) and is checked by
`tests/host/Consumer.test.ts`; `examples/consumer-sessions.ts` is the same program (`bun examples/consumer-sessions.ts [none|fake]`).
Import the packages' entries only (`@agent-harness/host`, `@agent-harness/sessions/services`, ...): any other path is internal and not importable from outside this repository ([PUBLIC_API.md](PUBLIC_API.md)).

## 1. The plugins file

Copy `config/plugins.consumer.yaml`: a clock, a storage (`libsql:./data/consumer.db`, a path relative to where the process runs, in a
folder that exists), the models, a provider, the harness and its router, the tools. Every module is a package specifier, so the file works
from any project that depends on these packages. Which packages to install: [PACKAGES.md](PACKAGES.md).

## 2. A session, a turn, a search

```ts
import { createHost } from "@agent-harness/host";

const host = await createHost({
  plugins: "config/plugins.consumer.yaml",
  embedding: "none",                           // or { model: "<provider>:<embedding model>" }
  agent: { model: "fake:scripted" },           // the one agent of every turn; or `agents`, your own source
  polling: { heartbeatSeconds: 0 },            // no loops are started here
});
const caller = { id: "me", name: null, kind: "user" } as const;

try {
  const { session } = await host.createSession({ caller });   // a fresh store has the types chat, evaluation, operation
  const turn = await host.generate({ caller, sessionId: session.id, message: "What time is it? Remember pelicans." });
  console.log(turn.turn.state);                                // final_answer

  await host.addMemory({ caller, sessionId: session.id, kind: "preference", statement: "The user likes pelicans" });
  await host.drain();                                          // embed what was queued (a long-running program calls host.start())

  const history = await host.searchHistory({ caller, query: "pelicans" });
  const memory = await host.searchMemory({ caller, text: "pelicans", sessionId: session.id });
  const read = await host.readHistory({ caller, sessionId: session.id, scopes: ["turn_full"], turns: { ids: [turn.turn.id] } });
  console.log(history.hits.length, memory.hits.length, read.turns.length);
} finally {
  await host.dispose();                                        // loops, then the unit of work, then the kernel
}
```

Each method opens a unit of work, commits when it returns and rolls back when it throws. The host fills in the tenant and the embedding.

## 3. Ask why

```ts
await host.explain("operations.memory.operations.recall.options.max_items");   // value, the layer that decided, what each layer offered
await host.doctor();                                  // seams, embedding, storage, prices, prompt sources, warnings
```

From a terminal: `bun run doctor`. The layers and their order are in [CONFIGURATION.md](CONFIGURATION.md); the host's options, seams
and loops are in [HOST.md](HOST.md).

Workspace link checks resolve each `workspace:` dependency from the directory of its declaring consumer, including consumer-local `node_modules` entries. The resolved package entry and installed link must both belong to the declared package in the current worktree. Root consumers retain normal root resolution; missing packages, incorrect identities and links into another worktree fail the check. No root hoist is required. The same preflight checks required runtime dependencies from each consumer. App preparation runs `bun install` when either check finds missing entries, then checks again before building.
