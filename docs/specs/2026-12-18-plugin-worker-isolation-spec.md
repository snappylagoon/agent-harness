# Plugin isolation: worker (spec)

Status: Spec only, 2026-12-18. Nothing is built. The capability enum entries already exist (w0), so no enum change is needed. The plugins-file field `isolation` is not in the schema yet: `PluginRowSchema` is strict, so a row with `isolation` is an error today. When the field is added it is add-only, and the host refuses `worker` with a clear error until the build in this spec is done. Part of [the plugin capabilities plan](2026-12-17-plugin-capabilities-plan.md) (step w9). See also [docs/PLUGIN_CAPABILITIES.md](../PLUGIN_CAPABILITIES.md).

## Goal

In-process plugin code cannot be sandboxed: it can call `fetch`, read files and spawn processes without the `ctx`. So the grants for `network`, `fs` and `native` are a promise, not a barrier (docs/PLUGIN_CAPABILITIES.md, "Enforced and promised").

The rule this spec unlocks: a marketplace plugin may hold `network`, `fs` or `native` only when its row says `isolation: worker`. The plugin then runs in a Bun Worker that has no ambient access. Every effect goes through the host, which checks the grant.

## The option

A row of `config/plugins.yaml` gets one new field:

```yaml
plugins:
  - id: some-plugin
    module: some-package
    isolation: worker      # process (default) | worker
```

| Value | Meaning |
|---|---|
| `process` | Default. The module runs in the host process, as today. |
| `worker` | The module runs in a Bun Worker. The host refuses this value until the build is done. |

The field is add-only: a file without it keeps its meaning. The error for `worker` names the row and says "isolation: worker is not built".

## The RPC ctx

The module is loaded inside the worker. Its `ctx` is a proxy. Each call on it is a typed message to the host. The host runs the same capability-checked `ctx` that w1 built, and it answers with the result or throws `capability_denied` (`AiErrorCode` in `core/src/ErrorCodes.ts`).

Rules:

- Only structured-clone data crosses. No functions, no class instances. Options are plain data.
- The host owns the grant check. The worker holds no grant and cannot change one.
- A message that names a capability the plugin does not hold gets `capability_denied`, as in process.

### Messages

| Message | Direction | Meaning |
|---|---|---|
| `command` | worker to host | A `ctx` call. It has a request id, a method and plain arguments. |
| `reply` | host to worker | The result or the error of one `command`. It carries the same request id. |
| `event` | host to worker | A fact the plugin subscribed to (a hook call, a bus event, a reload). |
| `cancel` | both | Stops one request by id (a turn was cancelled, a call timed out). |

Stale-reply rule: the worker keeps a map of open request ids. A `reply` whose id is not open (already timed out, cancelled or from an older worker) is dropped. Ids are not reused inside one worker run.

### Worker lifecycle

One pure function owns the transitions. In the code it is a named `as const` enum (or a discriminated union) `PluginWorkerPhase` with one reducer, as the repository rule asks.

| State | Event | Next state | Note |
|---|---|---|---|
| (none) | `start` | `starting` | The host creates the worker and sends the module path and the options. |
| `starting` | `ready` | `ready` | The module's `apply` finished. |
| `starting` | `error`, `timeout`, `exit` | `failed` | Fail closed: nothing was registered. |
| `ready` | `error`, `exit` | `failed` | The breaker counts it. |
| `ready` | `stop` | `stopped` | Unmount: the host removes the contributions and ends the worker. |
| `failed` | `restart` (breaker allows) | `starting` | A new worker; old request ids are void. |
| `failed` | `stop` | `stopped` | |
| `stopped` | any other | `stopped` | Stale events are dropped. |

Timeout and death: a request that gets no `reply` in its time limit fails with a timeout error. A worker that dies fails every open request. In both cases the host fails closed: the call is refused, not allowed. The contributions of the plugin are removed on unmount and when the worker is `failed`. The restart breaker is the same breaker the plugin hooks use.

## Seams that cannot cross

| Seam | Over the RPC |
|---|---|
| Hooks | The host calls the worker with an `event` and waits. The 2 s limit still applies, and a plugin allow counts as defer (the plan's hook rules). A timeout or worker death fails closed. |
| Registry contributions | Described as data (`register` with a plain entry). Entries that need a function are mounted by the host as a stub that calls the worker with a `command`. |
| `ui` contributions | Stay data. The worker cannot hand the app a component. |

A seam that needs a live object from the plugin stays in process. A plugin that needs one cannot take `isolation: worker`.

## Network and fs

The worker has no ambient `fetch` and no ambient `fs`: the host starts it with those globals removed or replaced by a call that fails. The plugin uses `ctx.network.fetch` and `ctx.fs`. The host checks the granted host or root on each call (same checks as in process, with the grant of `network` and `fs`), and then does the work itself.

## Native

Native effects go through w8's `plugin_native_call` only (the fixed allow-list). The worker cannot spawn a process. A worker plugin asks the host with a `command`.

## The WORKERS row

The worker is one new row in `packages/core/src/Workers.ts`:

| Field | Value |
|---|---|
| `id` | a new `WorkerId`, for example `PluginHost` = `plugin_host` |
| `source` | the worker entry file, for example `packages/kernel/src/PluginHostWorker.ts` |
| `bundled` | `PluginHostWorker` |
| `sibling` | `PluginHostWorker.ts` |
| env override | `AGENT_HARNESS_WORKER_PLUGIN_HOST` (from `workerEnvName`) |

`new Worker(` appears only in `packages/core/src/Workers.ts`. Every user calls `workerUrl(id, import.meta.url)`. `tests/guards/BundleGuards.test.ts` fails on any other `new Worker(`. The build scripts ship the entry beside the program's entry (`BuildSidecar.ts --registered-workers`). See docs/BUNDLE_CONTRACT.md and docs/COMPILED_BUILD.md.

Any child process the host starts for this feature sets `windowsHide: true`, so no console window shows in the packaged app.

### Bundles and imports

`BUNDLED_MODULES` and plugin bundles keep `@agent-harness/*` external. A worker is a separate module graph: it does not share the host's module instances, so it needs its own import of the plugin module. A packaged build must prove this the way `BundledGrepProof` does: copy the bundle to a temp folder with no sources and start the worker from there.

## Refusal behaviour now

| Trust | `network`, `fs`, `native` today |
|---|---|
| `marketplace`, `self_edited` | Refused. They stay refused until `isolation: worker` is built. |
| `user`, `bundled` | Held in process. The grant is a promise (`enforced: false`). |

After the build, a `marketplace` plugin with `isolation: process` and one of these capabilities stays refused. With `isolation: worker` it can be asked for and granted.

## Acceptance proof for the build

1. A worker proof in the packaged app: the worker starts from the bundle, `apply` runs, one `command` and its `reply` cross.
2. Kill and restart: kill the worker; the open requests fail closed, the contributions are removed, the breaker allows a restart, and the plugin works again.
3. `capability_denied` through the RPC: an ungranted `ctx.network.fetch` from the worker gets the error.
4. Stale reply: a `reply` after a timeout is dropped.
5. A golden step in the app tier (`bun run golden --tier=app`) that covers 1 to 3.
6. Tests: a transition table for the lifecycle reducer; a guard that `new Worker(` stays in `Workers.ts`.

## Open questions

- Where does the worker entry live: in the kernel package or in a new plugin-host package?
- How long is the request time limit, and is it per capability?
- Does one worker serve one plugin, or can several plugins share one worker? (This spec assumes one worker per plugin, so a crash stays small.)
- Which registry seams need a function and so cannot be offered to a worker plugin at first?
