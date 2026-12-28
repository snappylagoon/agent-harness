# Offline client SDK example

A small program over the released `@agent-harness/client-sdk` and its `@agent-harness/client-sdk/testing`
entry. It needs no server, model, network or repository checkout:

- `createLocalClient(fake.dispatch)` runs the public `AgentClient` over an in-memory fake (`createFakeLocal`).
- `createClient(...)` runs the same `AgentClient` over REST with an injected `fetch` answering offline.
- A scripted `fail(...)` answer shows the typed `AgentError` surface.

Both clients share the one `AgentClient` type; `main.ts` imports only the two public package entries.

## Dependencies

The example needs only the released client SDK package and its declared runtime dependency, `zod`:

```sh
# Package manager / registry, once the release is published:
bun add @agent-harness/client-sdk@^0.1.0 zod@^4.6.7

# Or offline from the repository root: build the release artifact (dist/sdks/client-sdk),
# then from examples/client copy the released package and zod into node_modules:
#   bun scripts/ClientSdkRelease.ts
mkdir -p node_modules/@agent-harness
cp -R ../../dist/sdks/client-sdk node_modules/@agent-harness/client-sdk
cp -R ../../node_modules/zod node_modules/zod
```

No `workspace:*` link, repository `src` path, `repo` condition or other repository package is used.
The release already inlines its protocol and OpenRouter types, so `node_modules` needs only those two
packages.

## Run

```sh
bun main.ts
```

Expected output:

```text
scripted failure: project_not_found (No project p-missing)
{"localProjects":0,"remoteProjects":0,"fakeCalls":["projects.list","projects.get"],"failureCode":"project_not_found"}
```

Typecheck the example against the released declarations with `tsc --noEmit` in this folder
(`tsconfig.json` has no `paths` or workspace mapping).
