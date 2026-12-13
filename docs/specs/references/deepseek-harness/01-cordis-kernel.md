# Cordis kernel (DeepSeek Harness vendor copy)

Paths are relative to `references/deepseek-harness/`. K = `vendor/cordis/src/`. Everything below was read from source only; nothing was run. The kernel is about 2,200 lines (context 152, service 125, registry 337, fiber 842, reflect 458, events 375, utils 297, logger 263).

## 1. Context

- A `Context` is a Proxy over a plain object (K/context.ts:46-57, `new Proxy<this>(this, ReflectService.handler)`). The root context also holds the root fiber and four built-in services: `reflect`, `registry`, `events`, `logger`.
- A child context is made with `extend(meta)`, which does `Object.create(getTraceable(this, this))` and copies the own properties of `meta` onto it (context.ts:76-85). Inheritance is prototypal, so the parent is never mutated and children see everything the parent has.
- `ctx.plugin()` creates a child via `parent.extend({ fiber: this })` (fiber.ts:270). This is the "per-plugin scope".
- `isolate(name, label?)` shadows the `symbols.isolate` map for ONE service name with a fresh symbol (context.ts:112-116). Below it, `name` resolves in a separate scope and does not fall back to the parent's provider until something provides it there. Two `isolate` calls with the same label join scopes.
- `intercept(name, config)` attaches per-service metadata for plugins started below it (context.ts:134-139). `Service[resolveIntercept]` merges it (service.ts:99-112).
- Services are read as `ctx.foo` through the proxy `get` trap (reflect.ts:177-206). Special keys (symbols, `then`, `_x`, numeric) bypass it. For a plugin fiber, reading a service the plugin did not `inject` throws `cannot get property "foo" without inject` (reflect.ts:185, 195-199). The root fiber (no runtime) gets unchecked access.
- The context is also a "def-site / use-site" pair (`symbols.shadow`, utils.ts:170-173). Service methods are re-bound so that `this.ctx` inside a service is the CALLER's context (utils.ts:176-206). This is how a service call "knows" which plugin called it.

## 2. Plugin shapes and registration

- Three shapes (registry.ts:92-95): function `(ctx, config)`, class constructed with `new (ctx, config)`, and object `{ apply(ctx, config) }`. Shared optional fields (registry.ts:100-111):

```ts
name?: string; Config?: StandardSchemaV1; inject?: Inject
provide?: string | string[]; intercept?: Dict<boolean>
```

- `Config` is a Standard Schema validator, not Schemastery-specific (registry.ts:104). `vendor/schemastery` implements `~standard` (schemastery/src/index.ts:290).
- Config is validated synchronously. Async validation throws `'Async config validation is not supported'` (fiber.ts:83-86). A failure raises `ValidationError` (fiber.ts:87-88).
- Plugin identity is the CALLBACK function. `resolve()` returns the function itself, or `plugin.apply` for an object (registry.ts:222-228). The runtime record is a `Map<Function, Runtime>` (registry.ts:197). Several `ctx.plugin(sameFn)` calls share one runtime and give one fiber each (registry.ts:322-330).
- Class vs function is decided by `isConstructor` (utils.ts:83-93): anything with a `prototype`, except generator functions. A plain `function` declaration is therefore treated as a class and called with `new`. Use arrows or `async function` for function plugins.
- Class plugin start (fiber.ts:278-284): `new callback(ctx, config)`, then each `instance[symbols.initHooks]` hook, then `instance[Service.init]()`. Its return value is treated as the effect.
- `ctx.plugin()` returns a `Fiber` wrapped so it is also a thenable. `await ctx.plugin(x)` resolves after load and rejects on config or apply errors (registry.ts:331-335, fiber.ts:776-782).
- `ctx.inject(deps, cb)` is shorthand for `plugin({ inject, apply: cb })`. It re-runs `cb` whenever a required service changes (registry.ts:300-302).
- `inject` can be an array, an object `name -> intercept config`, or a class-level `@Inject('name')` decorator (registry.ts:37-88). A method-level `@Inject` delays the method until the services exist.
- Missing `inject` entry means no access. The `inject` list is the ONLY way a plugin may read a service, and it is enforced at runtime (reflect.ts:195-199).
- Optional injection: not found as a distinct feature. `inject` is all-required (comment at registry.ts:106: "only loads while all are available"). The documented workaround is `ctx.get(name, strict?)`, which returns `undefined` with no inject requirement (reflect.ts:269-271).

## 3. Services

- Definition: `class Foo extends Service { constructor(ctx) { super(ctx, 'foo') } }`. The base constructor calls `ctx.reflect.provide(name, self, this[Service.check])` (service.ts:60). The service is mounted by `ctx.plugin(Foo)`, because the class is itself a class plugin.
- `Service` can be callable through `[Service.invoke]` (service.ts:53-55).
- `ctx.provide(name, value)` is a fiber effect (reflect.ts:313-349). It registers an `Impl { uid, name, value, ctx, check, isolate, dependents }` in `reflect.store[isolationKey]` and adds it to `fiber.provisions`. It notifies dependents only if the fiber is already ACTIVE (reflect.ts:330-332); otherwise `_updateState` notifies on the transition to ACTIVE (fiber.ts:616-622).
- Typing is by TypeScript module augmentation of `Context` (README.md:23-31). The kernel itself has no runtime type registry beyond `props[name]`.
- Multiple providers of one key in one scope: NOT supported. The second `provide` throws `service "x" has been registered at <plugin>` (reflect.ts:325-327). The only way to have two is `ctx.isolate(name)` (separate scope), or sequential replacement.
- Provider appears: `notify([name])` loops over all fibers of all runtimes, re-checks each fiber that injects `name` and passes the scope filter (`_checkImpl`), then `_refresh()` (reflect.ts:357-370). A fiber whose inject set is now complete moves to LOADING and applies. Then `internal/service` is emitted.
- The activation epoch is `revision:impl.uid:impl.uid…` for the injected services (fiber.ts:639-650). A provider that is REPLACED has a new `uid`, so the epoch changes and the dependent is unloaded and re-applied, even if the new provider appears right away. `_unload` ends with `_reload` if the epoch is not INACTIVE (fiber.ts:760-767).
- Provider disappears or is replaced, in order (reflect.ts:333-347, fiber.ts:734-768):
  1. The impl is deleted from `store` and `notify` runs. Dependents see a missing impl, get epoch INACTIVE, and start `_unload`.
  2. The provider's disposer awaits `impl.release`. Each dependent adds itself to `impl.dependents` in `_reload` (fiber.ts:705-708) and removes itself after its own disposers finish (fiber.ts:754-757).
  3. Only after all dependents have unloaded is `provisions.delete(impl)` run, and the provider fiber's own effects continue.
  - Guarantee: a dependent can still USE the old service while it tears down (comment fiber.ts:735-737, reflect.ts:339-345). Dependents always go down before their provider.
- `check` predicate: `Service[Service.check]` can return false to hide a provider from dependents (fiber.ts:625-637).
- A provider that fails is not an impl. `_getImpl(strict)` requires `impl.ctx.fiber.state === ACTIVE` (reflect.ts:277).
- Reading a service in an inactive context throws `cannot get required service "x" in inactive context` (reflect.ts:200).

## 4. Lifecycle

States (fiber.ts:177-184): PENDING, LOADING, ACTIVE, FAILED, DISPOSED, UNLOADING. Every change emits `internal/status` (fiber.ts:614).

- `ctx.effect(execute, label)` is the single ownership primitive (fiber.ts:446-589). `execute` may return a disposer, a promise of one, or a (async) iterable of disposers (fiber.ts:384-428). Anything else throws `TypeError('Invalid effect')`.
- Auto-disposed because they are all effects of the owning fiber: `ctx.on` listeners (events.ts:269), `ctx.provide` services (reflect.ts:314), `ctx.accessor`/`mixin` (reflect.ts:386, 406), child plugins (`ctx.plugin` registers its own fiber as an effect `'ctx.plugin()'`, fiber.ts:292-325), and timers (vendor/timer/src/index.ts:34-39, `ctx.effect(() => { ...; return () => clearTimeout(timer) })`).
- Disposal order:
  - Inside ONE effect: reverse of collection, sequential, awaiting async disposers (fiber.ts:459-467).
  - Across the TOP-LEVEL effects of a fiber: `_disposables.clear()` returns them reversed, but they are run with `Promise.all(...map(async …))` (fiber.ts:742). So sibling effects, including child plugins, are torn down concurrently, not strictly LIFO. The primer says to put order-dependent work in a single effect (docs/cordis-primer.md:42).
  - Cross-fiber: provider waits for dependents (see section 3).
- Errors in disposers are caught, logged and do not stop other disposers (fiber.ts:743-752).
- Errors in apply: logged, `_error` set, state FAILED, `epoch = INACTIVE` (fiber.ts:715-723). A FAILED fiber does NOT recover when dependencies change. It recovers only through `update()` (fiber.ts:656; README.md:115).
- A sync throw in `effect()` rolls back the partial effect (fiber.ts:549-565). If apply returns a rejected promise, the effect is disposed (fiber.ts:573-576).
- `effect` on a disposed or UNLOADING fiber throws `INACTIVE_EFFECT` (fiber.ts:447-450). `ctx.on` after disposal also throws (events.ts:304).
- ready/start/stop events: NOT found in the kernel. Only `internal/plugin`, `internal/status`, `internal/service` and the update/config events exist (events.ts:338-375). App-level readiness is done by the loader/launcher (docs/architecture.md:27, "launcher provides ... readiness"). Root `fiber.dispose` is `restart()`, not a stop (fiber.ts:359). In the README example, `root.fiber.dispose()` is shown as shutdown, so it effectively reloads the root (contradiction I did not resolve).
- Apply always starts after a `await Promise.resolve()` (fiber.ts:711), so even synchronous plugins load on a microtask.

## 5. Events

- Methods: `on`, `once`, `emit`, `parallel`, `serial`, `bail`, `waterfall`. They are mixed onto every `ctx` (reflect.ts:258).
- `emit`: sync, return values ignored (events.ts:207-210). `parallel`: `Promise.allSettled`, throws an `AggregateError` after all settle (193-200). `serial`: awaited in order, stops at the first value that is not null/false/undefined (218-224, `isBailed` at 12). `bail`: same but sync (232-238). `waterfall`: around-middleware, last argument is the innermost `next`. A listener that does not call `next()` vetoes. A second `next()` throws (250-265).
- Order is registration order. `{ prepend: true }` (or a bare `true`) inserts at the front (events.ts:267-271). `{ global: true }` ignores the context filter.
- There is no before/after hook system as such. "Before" is `prepend`, "around" is `waterfall`. `internal/*` events are the framework's hooks.
- Listener filtering: `emit(thisArg, name, ...)` filters by `thisArg[Context.filter]` (events.ts:168-171). The service-change notification uses this to only reach the matching isolation scope (reflect.ts:372-374).
- Per-listener errors: `emit` and `bail` do not catch, so one listener throwing breaks the dispatch. Only `dispatch()` (used for `internal/plugin`) is contained per listener (fiber.ts:149-167, events.ts:182-185).
- Typing: augment `interface Events` (README.md:28-30). The dispatch mode is by convention only (docs/cordis-primer.md:22-25 says `@mode` tags are checked by a generated catalog). The kernel does not enforce mode.
- Listener `this` is rebound to the registering context (`reflect.bind(listener)`, events.ts:305). Disposers returned by `on` return `true` if the listener was still registered.

## 6. Registry, update, restart, dispose

- `registry` is `Map<callback, Runtime{ name, callback, fibers, Config }>` (registry.ts:136-145, 197). `registry.delete(plugin)` disposes every fiber of that callback and drops the runtime (registry.ts:258-267).
- `fiber.dispose()` unloads, removes the fiber from its runtime, and deletes the runtime when no fibers remain (fiber.ts:292-325).
- `fiber.restart()`: `_revision++` then `_refresh()`, which makes the epoch change, so unload then reload (fiber.ts:790-796).
- `fiber.update(config)` (fiber.ts:805-841):
  1. Resolve and validate the candidate now if loaded (throws `ValidationError`).
  2. Emit `internal/commit` for persistence (unless `noSave`).
  3. Store the raw config and clear `_error`.
  4. Run the `internal/update` waterfall with `restart` as the innermost `next`. A plugin may register `ctx.on('internal/update', (cfg, next) => ...)` and skip `next()` to apply config in place, with no restart. Otherwise the default is a full restart (fiber.ts:139-146 in events.ts, which routes the hook per fiber).
- So config change re-applies a plugin by default restart (dispose all effects, then apply again) unless the plugin opts into in-place update.
- Hot reload of code is not in the kernel. `vendor/hmr/src/index.ts:354-391` does: `registry.delete(oldPlugin)`, then `oldFiber.parent.registry.plugin(newPlugin, oldFiber.rawConfig, ...)`, and falls back on failure. The kernel only supplies delete, plugin and rawConfig. Loader config trees are out of scope for this report.

## 7. Invariants plugin authors must uphold

- Every registration goes through `ctx.on`, `ctx.provide`, `ctx.effect` or a helper built on them. A raw `setTimeout`, global listener or module-level registry is invisible to the kernel and survives reloads (docs/cordis-primer.md:41).
- Never use `ctx` of a disposed fiber, and avoid capturing `ctx` in work that outlives the plugin. `INACTIVE_EFFECT` throws; there is no cancellation of in-flight async work except the iterator epoch check (fiber.ts:418).
- Declare every consumed service in `inject`. The proxy enforces it at runtime.
- Do not create a service for a key already in the same scope. It throws.
- Config must be validated synchronously. Plugin function identity must be stable between registrations (identity = callback).
- If teardown order matters, keep the work in one effect.
- Mutating a service value outside the provider fiber is illegal (`set` requires the same fiber, reflect.ts:296-298).

## 8. Sharp edges

- The proxy and "shadow" context machinery is the most complex part (utils.ts:121-243). `ctx.foo.bar()` runs through traceable proxies so `this.ctx` differs per caller. Identity is not preserved: `ctx.foo !== ctx.foo`-style comparisons and `WeakMap` keys on service objects can surprise. `symbols.original` retrieves the raw target (utils.ts:178).
- `instanceof Service` is overridden (service.ts:114-124) to cope with proxies. Class identity across duplicated copies of Cordis is handled by `Symbol.for` brands (`Context.is`, context.ts:60-66).
- A `function` declaration plugin is treated as a class (utils.ts:83-93).
- Registry identity is the callback. Hot reload works only because HMR swaps the function in the map. Two different closures of the "same" plugin are two plugins.
- Async apply: its returned promise's disposer is collected when it resolves. If the fiber is disposed in between, `disposeAfter` waits for setup then disposes (fiber.ts:503-511, 539-540). Resources acquired by an async apply after teardown starts depend on the author checking.
- FAILED fibers stay failed across dependency changes (README.md:115).
- `emit` and `bail` listener exceptions propagate to the emitter.
- Sibling effect disposal is concurrent (fiber.ts:742).
- Memory: `provisions`, `dependents` and `_hooks['internal/update']` hold references until teardown completes. A dependent that never finishes unloading blocks its provider's disposal forever (`while` loop awaiting `_release`, fiber.ts:738-740); there is no timeout.
- `registry.counter` increments on every read (registry.ts:206-209).
- Both `docs/capability-seams.md` and `docs/architecture.md` describe usage rather than kernel behaviour. Core services are named as `ctx.llm`, `ctx.sessions`, `ctx.tools` etc. (capability-seams.md graph, architecture.md:15-60). Replacement is done by YAML patches on config rows (architecture.md:31-33).

## What we would need to replicate in our code (prioritised)

1. A fiber/scope object per plugin with one ownership primitive `effect(execute) -> dispose`. Every listener, service, child plugin and timer goes through it. Reverse-order disposal inside an effect, error-isolated, idempotent, rolled back on a throwing setup.
2. A `ctx` that is a prototype chain (`extend`) with a runtime-enforced `inject` check on service access.
3. `provide(name, value)` with one provider per key per scope, plus `dependents` tracking so a provider never tears down before its dependents.
4. Epoch-based re-apply: dependents are re-applied when a provider appears, disappears or is replaced (replacement gives a new impl uid).
5. A registry keyed by plugin callback, with `plugin`, `delete`, `restart`, `update(config)`, and an `internal/update` waterfall hook so a plugin can apply config in place.
6. Typed events with the five modes and `prepend`, plus the internal events `plugin`, `status`, `service`, `config`, `commit`, `update`.
7. Fiber states with `internal/status` events and a FAILED state that needs explicit update to recover.
8. Config validation via a Standard Schema interface. Our own schema library could be swapped in without taking Schemastery.
9. A timer service as the template for "disposable helper" plugins (about 150 lines).
10. For hot reload: swapping the callback in the registry while keeping `rawConfig`.

## What we should NOT copy

- The Proxy and shadow/traceable machinery for per-caller `this.ctx` (utils.ts:121-243, reflect.ts:177-241). A plain explicit `ctx` argument to service methods, or a scoped handle at `inject` time, is far simpler and debuggable. It does cost the "magic" `ctx.foo` access.
- The `isolate` / `intercept` features unless we have a concrete need for two implementations of one key.
- The `new` vs call heuristic (`isConstructor`) and the decorator-based `@Inject`. Pick one plugin shape.
- Stack-splicing error composition (`composeError`, `buildOuterStack`) and mixins that forward methods onto `ctx` (`ctx.on`, `ctx.plugin`).
- Unbounded waiting for dependents without a timeout.

## Open questions I could not answer from the source

- How optional injection is meant to be done in practice (only `ctx.get` was found; no `optional` flag).
- Whether `ready`/`start`/`stop` events exist in the loader or launcher packages (not in the kernel; I did not read `vendor/loader`, `packages/boot`).
- What `root.fiber.dispose()` means for application shutdown, since the root disposer is `restart()` (fiber.ts:359).
- The behavior when an in-place `internal/update` handler throws midway (no rollback code seen).
- Whether the kernel has tests: none in `vendor/cordis`, and I found no AGENTS/CLAUDE notes there. Docs under `docs/cordis-api/` and `docs/cordis-tutorial/` exist but were only skimmed.
- The Schemastery details (volatile values, `Schema.extend`) and the loader's role in config-driven mounting were only partially read.
