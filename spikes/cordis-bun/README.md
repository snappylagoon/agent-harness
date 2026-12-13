# Cordis on Bun: spike

Question: can DeepSeek's Cordis setup run directly on Bun? Measured with Bun 1.4.5 on Windows, `@deepseek-ai/cordis` 4.1.0 and
the loader, include and HMR plugins from npm (MIT, published; also vendored in `references/deepseek-harness/vendor`). Installed
with `--ignore-scripts`. Not part of the main suite (the files are not named `*.test.ts`).

```
cd spikes/cordis-bun
bun install --ignore-scripts
bun test ./kernel.spike.ts      # the kernel: 7 checks
bun loader.ts                   # the config-row loader: create, update, remove
bun reload/swap.ts              # code reload: loader on source vs bundle swap, 50 swaps
bun reload/hmr-live.ts          # the HMR plugin
```

## Results

| Question | Result |
|---|---|
| Does the kernel run on Bun? | **Yes.** 2,865 lines, no Node-only API (Buffer is feature-detected). 7 of 7 checks pass. |
| A service is provided and injected by key; a consumer waits for its provider | Yes |
| Replacing a provider re-applies every dependent on the new one, disposing them first | Yes (`registry.delete(old)` then `plugin(new)`) |
| A second provider of one key in one scope | Refused, with the key named |
| A plugin's listeners, timers (via `effect`) and services are undone when it is disposed | Yes |
| Waterfall events as middleware | Yes. The signature is `waterfall(name, ...args, inner)`; listeners get `(...args, next)` |
| A failing plugin | Rejects its own load; the others carry on |
| Optional use of a service | Only `ctx.get(name)`, which is `undefined` when absent (there is no optional `inject`) |
| Does the config-row loader run on Bun? | **Yes.** `create`, `update` of config, and `remove` mount, remount and dispose plugins by module specifier |
| `loader.update(id, { name })` to a different module | **Does not remount.** Observed, not investigated. Remove and create instead |
| Edit a plugin and its dependency, then update the entry (loader on source files) | **Stale.** Bun's module cache keeps the old code and the old dependency |
| Bundle the plugin with `Bun.build`, load the bundle, remove and create | **Works.** New code, **fresh dependency**, and the shared kernel keeps its class identity (`instanceof` is true) |
| Kernel kept external with a relative path (`"./kernel"`) | **Inlined anyway**, so identity is lost. Use a bare specifier that resolves from source and bundle alike (`@harness/kernel`) |
| 50 swaps | Correct every time (last version applied), **RSS +11 MB** (Bun never evicts old modules): bounded growth, so cap reloads per process |
| The HMR plugin | Mounts, but with default options a file change **did not reload** anything. Not tuned: read it as "does not work out of the box", not "impossible" |

## What this means

- The kernel and the loader are usable on Bun **as published**. No vendoring is required for them.
- Their HMR is not: it relies on Node's private module cache. Code reload needs our own technique: **bundle the changed plugin
  with the kernel external, then remove and create its entry.**
- A shared kernel must be a real resolvable package, imported by every plugin through a bare specifier.
- Reload leaks a little memory per swap by design of Bun's module cache. Plan a periodic process swap.

## Not yet answered

- Growth over hundreds of swaps with a realistic plugin size.
- Why `update` ignores a changed `name`.
- How the HMR plugin should be configured, if it can work on Bun at all.
- Behaviour on Linux and macOS.
- Whether a plugin that holds open handles (sockets, child processes) is disposed cleanly through `effect` on swap.
