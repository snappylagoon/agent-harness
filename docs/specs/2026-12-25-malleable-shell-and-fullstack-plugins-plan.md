# Malleable shell and full-stack plugins: plan

Status: Plan, proposed 2026-12-25. Two coupled vertical tracks inspired by Pi Roam (`@earendil-works/chord` + `pi-roam`): Track A (`UI_CONTRACT = 10`: component tokens with `BuiltIn` wrapper props, `app.hold`, `app.sidebar.header` / `app.sidebar.footer`, and generated `data-slot` landmarks) and Track B (unifying Cordis `plugin.json` backend fibers with `agh-ui://` frontend modules in one folder, plus packaged `ui-sdk` + `bun` self-compilation in installed desktop builds).

## 1. Goal and non-goals

Today an installed desktop app has two disconnected plugin mechanisms and two blind spots:

1. **Shell chrome is closed to installed plugins.** `packages/protocol/src/wire/Ui.ts` (`UI_CONTRACT = 9`) offers 26 slots covering the chat thread, the composer (`chat.composer`), the dock (`app.pane`), the right sidebar (`app.sidebar.right`), floating widgets (`app.floating`), Settings tabs (`settings.tab`), the nav bar (`app.nav.item`) and the palette (`app.palette.item`). None of them reaches the left sidebar header (`SidebarFrame.tsx`) or mounts an app-lifetime headless hold (`pageHold` in Pi Roam's `plugins/chrome/frame.tsx`). Furthermore, our replaceable slots (`chat.composer`, `app.pane`) are all-or-nothing: a plugin that wants to wrap the composer or sidebar header in an animation, sparkle border or extra filter chip must reimplement the entire control instead of receiving `props.BuiltIn` as Pi Roam's component tokens (`TitleBarView`, `CodingScreenTitle`, `ComposerFooterView`, `AnswerFoot`) do.
2. **Backend and frontend plugins live in separate worlds.** Engine plugins (`packages/kernel/src/Manifest.ts`, `plugin.json`, `definePlugin`) run in the Bun host on Cordis (`ctx.tools`, `ctx.hooks`, `ctx.data`, `ctx.pluginEvents`), distributed via `scripts/PluginRelease.ts` and `packages/plugin-marketplace/src/Engine.ts` into `<appData>/plugins/engine-cache/`. UI plugins (`packages/protocol/src/wire/UiPlugin.ts`, `ui.plugin.json`, `defineUiModule`) live in `<appData>/ui-plugins/<id>/` and serve `.js`/`.css` over Tauri's `agh-ui` custom URI scheme (`apps/agent-harness-app/src-tauri/src/lib.rs:94-119`). Only bundled core plugins (`task-board` via `apps/agent-harness-app/src/modules/BundledModules.ts`) can ship both halves, because `agh-ui` only reads `<appData>/ui-plugins/`.
3. **Installed desktop apps cannot compile `.tsx`/`.ts`/`.css` plugin sources offline.** `packages/ui-sdk/src/Template.ts` falls back to `join(import.meta.dir, "..")` when `AGENT_HARNESS_UI_SDK_DIR` is unset, `packages/plugin-ui/src/Tools.ts:154` spawns bare `"bun"` on `PATH` (which fails in scrubbed Windows shortcut/supervisor environments and compiled sidecars), and `packages/ui-sdk/src/BuildCli.ts:39` runs `bun x tsc` (which attempts network package resolution if `typescript` is not pre-staged). Neither `PrepareManagedDesktop.ts` nor `PrepareSidecar.ts` stages `packages/ui-sdk` into packaged resources, and `DesktopProfile.ts:45-48` sets `options.directory` for `ui-plugins` without wiring `ui-tools` or `AGENT_HARNESS_UI_SDK_DIR`.

### Goals

1. **Track A (`UI_CONTRACT = 10`) — Malleable shell without source access:**
   - Add `app.hold` (app-scoped zero-box lifecycle slot, modeled on Pi Roam's `pageHold` + `HoldBoundary`), keeping `module.css` linked in `document.head` and running effect/portal/Web-Animations-API modules for the window's lifetime with per-plugin `ErrorBoundary` and 3-strike crash disable (`Crashes.ts`).
   - Add `app.sidebar.header` and `app.sidebar.footer` in `SidebarFrame.tsx` for both additive rows/actions and `replaces: "app/sidebar.header"` component-token replacement.
   - Generalize **Component Token `BuiltIn` wrapper props** across replaceable single-winner and token slots (`app.sidebar.header`, `chat.composer`, `chat.header`) so `defineUiModule((api) => (props) => ...)` receives typed slot props including `BuiltIn: ComponentType<Partial<SlotModel>>`, remaining 100% backward-compatible with contract 5–9 zero-arg factories (`(api) => ReactNode | ComponentType<{}>`).
   - Standardize stable `data-slot` landmarks across shell chrome (`sidebar-header`, `sidebar-chats`, `sidebar-project`, `sidebar-account`, `sidebar-nav`, `chat-header`, `pane-tabbar`) and generate their reference table from a single protocol constant via `packages/plugin-ui/src/Docs.ts` (`ui_plugin_read` `op: "docs"`, topic `landmarks`).
2. **Track B — Single full-stack plugin folder (`plugin.json` + `ui` facet) & self-contained desktop compilation:**
   - Let one repo/folder (`plugin.json` with an optional `ui` facet block, `src/server.ts` / `src/index.ts` + `src/web.tsx`) compile, validate, install, grant, run, disable and uninstall atomically across Cordis and `agh-ui://`, while preserving 100% backward compatibility with existing `packages/plugin-*` manifests, GitHub community releases, and standalone `ui.plugin.json` folders.
   - Bridge `src/server.ts` and `src/web.tsx` seamlessly over `ctx.data` (automatic manifest-scoped `api` exposure without manual `plugins.desktop.yaml` `apiAllow` edits), `ctx.pluginEvents`, and typed `api.data` / `api.events` helpers on `UiPluginApi` backed by `ScopedClient`.
   - Ship a self-contained `ui-sdk` bundle (`templates/`, `src/`, `@types/react`, offline TypeScript checker) alongside the packaged engine in `PrepareManagedDesktop.ts` and `PrepareSidecar.ts`, resolving `bun` deterministically (`AGENT_HARNESS_BUN` → bundled `runtime/bun.exe` / `process.execPath` with `BUN_BE_BUN=1` → `find_bun` search paths) with `windowsHide: true` and an allow-listed child environment.

### Non-goals

- Removing or weakening `UI_PROTECTED_BUILTINS` (`app/approval`, `app/send`, `app/stop`, `app/settings` in `packages/protocol/src/wire/Ui.ts:154`) or `PROTECTED_PATHS` (`packages/host/src/BuiltInHooks.ts:103`). Approval cards, send/stop controls, permission gates and Settings entrypoints remain unreplaceable and unhideable.
- Allowing `unsafe-eval`, `unsafe-inline` scripts, `blob:` scripts, or remote origins in `tauri.conf.json` CSP (`tests/app/Csp.test.ts` invariants hold unchanged).
- Breaking contract 1–9 `ui.plugin.json` plugins, bundled `packages/plugin-*` packages, or community single-file engine releases.
- Redesigning tablet/mobile navigation (`< 1024px` responsive behavior is preserved as-is per `AGENTS.md`).

---

## 2. Grounding in current code and Pi Roam

| Concern | Pi Roam (`references/pi/apps/roam`) | Agent Harness today (`main` / `0703094f7`) | Gap closed by this plan |
|---|---|---|---|
| **App-lifetime headless / style hold** | `PageHolds` (`pageHold`) rendered once in `plugins/chrome/frame.tsx:54-56`, each wrapped in `HoldBoundary` (`hold-boundary.tsx`) which blanks on throw and resets when `props.Hold` identity changes on re-apply. | `Loader.ts:41-60` (`ensureCss`) only links `<link data-ui-plugin>` when `loadUiModule()` runs, which only happens when `<ModuleEntry>` mounts in a visible slot (`ModuleEntry.tsx:221`). Navigating away or having no visible slot unmounts the component; `retainModules` (`Loader.ts:86-98`) sweeps CSS when views leave `ui.contributions.list`. | `UiSlotId.AppHold = "app.hold"` mounted once inside `ShellFrame` (`Shell.tsx`), zero layout box, `ErrorBoundary` + `Crashes.ts` 3-strike disable, keeping `module.css` and effects alive across all routes and cleanly unlinking on disable/crash. |
| **Component tokens with `BuiltIn`** | `TitleBarView`, `CodingScreenTitle`, `ComposerFooterView`, `AnswerFoot` pass `{ ...model, BuiltIn }` so a 15-line facet filters or wraps `<BuiltIn {...model} />` without reimplementing state. | `ReplaceableComposer` (`ComposerSlot.tsx:29-52`) and `ReplacedPane` (`PaneHost.tsx:135-151`) call `entry.render(ctx, pos)` with zero props passed into the module's returned component (`ModuleEntry.tsx:203`: `createElement(made as () => ReactNode)`). | `ModuleEntry` forwards `slotProps` (including `BuiltIn`) into `createElement(made, slotProps)`. `ReplaceableSlot` generalizes `ReplaceableComposer` for `app.sidebar.header`, `chat.composer`, and `chat.header`. |
| **Left sidebar chrome** | `RailView`, `RailFootView`, `CodingRailSections` (`slot: "header" \| "body"`) in `plugins/coding/rail-view.tsx` with `data-coding-rail`, `data-coding-section` attributes. | `SidebarFrame.tsx:37-62` hard-codes `<SidebarHeader>` (search input + `<SortButton />`), `FadeScroll` (`data-slot="sidebar-chats"`), and three `<SidebarFooter>` rows (`ProjectSelector`, `AccountUsageButton`, `NavBar`). | `app.sidebar.header` (token `app/sidebar.header` + additive after-items) and `app.sidebar.footer` (additive rows above `NavBar`), preserving `--chrome-height` (40px), `--chrome-control-height` (32px), and Tauri `dragRegionProps(frame, "deep")`. |
| **Full-stack plugin unit** | One repo (`plugin.json`, `contract.ts`, `server.ts`, `web.tsx`, `CHANGELOG.md`); `pi-roam plugin new/check/apply` builds and hot-applies both server and web facets together. | Split between `plugin.json` (`packages/kernel/src/Manifest.ts`, `EngineInstaller` rejecting multi-file assets, `Community.ts`) and `ui.plugin.json` (`packages/plugin-ui/src/Store.ts`, `UiPlugins.ts`). | Unified `plugin.json` with optional `ui` block (`entries`, compiled `web.js` / `web.css`), staged atomically into both Cordis and `agh-ui` serving, with unified trust/capability + UI scope approval. |
| **Offline compilation in installed app** | Ships `@earendil-works/pi-roam` source/types + `tsconfig.plugin.json` in the release tarball (`writing-plugins.md` §10–11). | `PrepareManagedDesktop.ts` copies `runtime/bun.exe` and `engine/engine.js` (pinned in `normal-engine.json` / `managed-install.json`), omitting `packages/ui-sdk` and TypeScript. | `PrepareManagedDesktop.ts` & `PrepareSidecar.ts` stage `ui-sdk/` (templates, SDK types, bundled TS compiler API check without `bun x`), wired via `DesktopProfile.ts` and `AGENT_HARNESS_BUN`. |

---

## 3. Track A — Shell Malleability (`UI_CONTRACT = 10`)

### 3.1 Protocol contract (`packages/protocol/src/wire/Ui.ts`)

Bump `UI_CONTRACT` from `9` to `10` (`export const UI_CONTRACT = 10; export const UI_SHELL_CHROME_SINCE = 10;`). Regenerate `apps/agent-harness-app/src/slots/Mirror.generated.ts` via `bun run gen:ui-mirror`.

#### New slots in `UiSlotId`

| Enum key | Wire `UiSlotId` | `since` | `kinds` | `cardinality` | `scope` | `replaceable` | Built-in token id | `bindings` | `when` context |
|---|---|---|---|---|---|---|---|---|---|
| `AppHold` | `"app.hold"` | `10` | `["module"]` | `"many"` | `"app"` | `false` | none | `[]` | `["route"]` |
| `AppSidebarHeader` | `"app.sidebar.header"` | `10` | `["button", "badge", "module"]` | `"many"` | `"app"` | `true` | `"app/sidebar.header"` | `["project.id", "session.id"]` | `["route"]` |
| `AppSidebarFooter` | `"app.sidebar.footer"` | `10` | `["button", "badge", "panel", "module"]` | `"many"` | `"app"` | `false` | none | `["project.id", "session.id"]` | `["route"]` |
| `ChatHeader` | `"chat.header"` | `10` | `["module"]` | `"one"` | `"chat"` | `true` | `"app/chat.header"` | `["session.id", "session.type"]` | `["route", "session_type"]` |

Validation rules added to `UiEntry` (`packages/protocol/src/wire/Ui.ts:346-435`):

1. **`app.hold` takes only `kind: "module"`** with `requires.contract >= 10`. It refuses `replaces`, `hidden`, `place`, `after`, `default_position` and `width`.
2. **`app.sidebar.header` supports both mechanisms of Pi Roam:**
   - **Token replacement (`replaces: "app/sidebar.header"`)**: requires `kind: "module"` and `requires.contract >= 10`. When multiple active plugins declare `replaces: "app/sidebar.header"`, the lowest `priority` (default `0`, tie-broken by `order` then `id`) wins; losing replacements are recorded in `ignoredReplacements` (surfaced in Settings > Extensions just like ignored pane replacements in `Entries.ts:19-34`). `hidden: true` is **refused** on `app/sidebar.header` and `app/chat.header` (`"a chrome header token is drawn in place and cannot be hidden"`), so session search and session switching cannot be accidentally blanked by a manifest flag.
   - **Additive entries (no `replaces`)**: `button`, `badge` or `module` entries sorted by `order`. Inline `button` and `badge` entries render inside the header row's trailing action group (at `--chrome-control-height` 32px, before `<SortButton />`), while additive `module` entries render either inline (`place` omitted) or as a stacked `--chrome-height` sub-row below the search row when the module renders a full-width bar.
3. **`UI_PROTECTED_BUILTINS` invariant**: `["app/approval", "app/send", "app/stop", "app/settings"]` remains enforced before any slot check (`Ui.ts:386-388`, `Slots.ts:127`). In addition, `ShellNavigation`'s Settings link (`app/settings`) and `ComputerStopControl` remain outside replaceable slots.
4. **`NO_SESSION_SLOTS` update (`Ui.ts:216`)**: add `UiSlotId.AppHold`, `UiSlotId.AppSidebarHeader`, `UiSlotId.AppSidebarFooter` so manifest `command` actions (which require a bound chat session) are refused at validation time with a clear message guiding authors to `app` or `navigate` actions (or `api.client` in a module).

### 3.2 `app.hold`: App-lifetime headless, CSS, and animation modules

Modeled directly on Pi Roam's `PageHolds` (`frame.tsx:54-56`) and `HoldBoundary` (`hold-boundary.tsx`), adapted to Agent Harness's `Loader.ts` and `Crashes.ts`:

- **Mount site**: Rendered once inside `Shell` (`apps/agent-harness-app/src/layout/Shell.tsx`), inside `<ShellFrame>`'s `before` fragment alongside `<NotificationSync />` (so holds live inside `AppLocalization`, `ThemeProvider`, `ClientProvider`, `QueryClientProvider`, `SlotsProvider`, `WorkspaceNavigationProvider`, and `SidebarProvider`, and survive every route transition between Chats, Projects, Settings, and plugin screens `/x/<owner>/<id>`):
  ```tsx
  // apps/agent-harness-app/src/slots/HoldHost.tsx
  export function HoldHost({ route }: { readonly route: string | null }) {
    const entries = useSlot(UiSlot.AppHold, { route });
    if (entries.length === 0) return null;
    return (
      <div data-slot="app-holds" hidden aria-hidden="true" className="hidden">
        {entries.map((entry, index) => (
          <HoldEntry key={entry.id} entry={entry} route={route} index={index} count={entries.length} />
        ))}
      </div>
    );
  }
  ```
- **Zero visual box & portal freedom**: The host container `<div data-slot="app-holds" hidden aria-hidden="true" className="hidden">` generates zero layout boxes (`display: none`), never shifts `--chrome-height` rows or flex splitters, and renders no loading spinner (`ModuleEntry` gains `headless?: boolean`; when `headless` is `true`, `Loading` returns `null` instead of `<Spinner /> Loading {title}` while `loadUiModule` resolves, and `Ready` renders `{body}` directly without a wrapper `<div className="ui-plugin-...">` box). A hold module that returns `null` (pure `useEffect` Web Animations API / keyboard listener / theme CSS injector) or returns a `createPortal(...)` overlay works cleanly.
- **Automatic `module.css` lifecycle**:
  1. When an active plugin has an `app.hold` entry (or when `preview` is enabled in that window via `useSession().preview`), `HoldHost` mounts `ModuleEntry`, calling `loadUiModule(view, exportName)` (`Loader.ts:62`).
  2. `loadUiModule` calls `ensureCss(view)` (`Loader.ts:41-60`), appending `<link rel="stylesheet" href="http://agh-ui.localhost/<plugin>/module.css?v=<hash>" data-ui-plugin="<plugin>" data-ui-key="module.css|<hash>">` to `document.head`.
  3. On hot re-apply (`agha ui plugins apply` / `ui_plugin_write` `op: "install"`), `view.hash` changes; `ensureCss` atomically swaps the `<link>` tag to the new `?v=<hash>` URL (`Cache-Control: no-store` in `lib.rs:109`) and `<Loading key={view.hash}>` remounts the module factory, running the previous `useEffect` cleanup (cancelling any `Element.animate()` Web Animations or `MutationObserver` instances) before starting the new effect.
  4. On disable, uninstall, safe mode, or 3-strike crash: `UiSync` receives `ui_changed` over `client.ui.watch`, calls `applyViews`, removes the owner's entries from `SlotRegistry`, and calls `retainModules(...)` (`Loader.ts:86-98`), which removes `link[data-ui-plugin="<plugin>"]` from `document.head` immediately.
- **Crash isolation & 3-strike auto-disable**:
  - `HoldEntry` wraps each hold in `<ErrorBoundary resetKey={entry.moduleHash} fallback={...}>`. Unlike visible slots, a crashed hold renders `null` (never an `<EntryPlaceholder>` inside a hidden container) and calls `recordCrash(entry.id)` (`Crashes.ts:16`).
  - Asynchronous throws (`setTimeout`, `Promise` rejections, `requestAnimationFrame` callbacks) are caught by `installAttribution` (`apps/agent-harness-app/src/modules/Attribution.ts:16`), which matches the plugin's `agh-ui` URL in `ErrorEvent.filename` or `error.stack` and calls `recordPluginCrash(plugin)`.
  - At `CRASH_LIMIT = 3` (`Crashes.ts:5`), `recordCrash` invokes `client.ui.plugins.setStatus({ id: plugin, status: "disabled" })` (or the unified full-stack UI disable action in Track B), posts a `SessionNotices` banner (`"UI plugin <id> crashed 3 times and was turned off"`), unmounts the hold, and strips its `<link data-ui-plugin>` stylesheet.

#### `HoldEntry` runtime state machine

 States: `loading` | `mounted` | `crashed` | `disposed` (owned per `(entry.id, view.hash)` generation).

| State | Event | Next state | Side effects |
|---|---|---|---|
| `loading` | `ModuleLoaded(factory)` | `mounted` | Link `module.css` if declared; invoke `factory(api)` and mount component/effects. |
| `loading` | `ModuleLoadFailed(err)` | `crashed` | Increment `recordCrash(entry.id)`; log once; render `null`. |
| `mounted` | `RenderOrEffectThrow(err)` | `crashed` | Run React cleanup of partial tree; `recordCrash(entry.id)`; render `null`; if count == 3, disable plugin & unlink CSS. |
| `mounted` | `HashChanged(nextHash)` | `loading` | Run effect cleanups (` animations.cancel()`, `observer.disconnect()`); swap `<link data-ui-key>` to `nextHash`. |
| `crashed` | `HashChanged(nextHash)` | `loading` | Clear boundary error for new code generation (matching Pi Roam `HoldBoundary.getDerivedStateFromProps`); retry load. |
| `loading` \| `mounted` \| `crashed` | `EntryRemoved` | `disposed` | Unmount React tree; `retainModules` removes `import` cache entry and `<link data-ui-plugin>`. |

### 3.3 Component Token Replacement with `BuiltIn` wrapper props

In Pi Roam (`docs/ui-extension-points.md`), a component token passes both the domain props and `BuiltIn` (the default implementation component) to the winning replacement:
```tsx
function MyHeader(props: UiSidebarHeaderProps) {
  const { BuiltIn } = props;
  return (
    <div className="sparkle-shell">
      <BuiltIn {...props} />
    </div>
  );
}
```
This eliminates the fragility of full-replacement slots: the plugin does not need to recreate `<input type="search">`, localization keys (`app.sidebar.searchSessions`), focus rings, keyboard shortcuts, or `<SortButton />`, yet it can wrap `<BuiltIn />`, override individual props (e.g. `<BuiltIn {...props} placeholder="Filter chats..." />`), add sibling controls, or replace the rendering completely.

#### SDK & `ModuleEntry` signature extension (backward-compatible)

In `packages/ui-sdk/src/index.ts`:

```ts
export type UiSidebarSortMode = "recent" | "smart";

export type UiSidebarHeaderModel = {
  readonly query: string;
  readonly setQuery: (next: string) => void;
  readonly sort: UiSidebarSortMode;
  readonly toggleSort: () => void;
  readonly projectId: string | null;
  readonly sessionId: string | null;
  /** Props required on custom non-interactive header containers so Tauri frameless window dragging keeps working. */
  readonly dragProps: Readonly<Record<string, string>>;
};

export type UiSidebarHeaderProps = UiSidebarHeaderModel & {
  readonly BuiltIn: ComponentType<Partial<UiSidebarHeaderModel>>;
};

export type UiComposerSlotModel = {
  readonly sessionId: string | null;
  readonly projectId: string | null;
  readonly running: boolean;
};

export type UiComposerSlotProps = UiComposerSlotModel & {
  readonly BuiltIn: ComponentType<Record<string, never>>;
};

export type UiChatHeaderModel = {
  readonly sessionId: string;
  readonly title: string;
  readonly sessionType: string | null;
  readonly parentSessionId: string | null;
  readonly dragProps: Readonly<Record<string, string>>;
};

export type UiChatHeaderProps = UiChatHeaderModel & {
  readonly BuiltIn: ComponentType<Partial<UiChatHeaderModel>>;
};

export type UiChromeApi = {
  readonly route: string | null;
  readonly projectId: string | null;
  readonly sessionId: string | null;
  readonly sidebarOpen: boolean;
  readonly toggleSidebar: () => void;
};

export type UiPluginApi = {
  readonly composer?: UiComposerApi;
  readonly chat?: UiChatApi;
  readonly pane?: UiPaneApi;
  readonly chrome: UiChromeApi;
  readonly data: UiPluginDataApi;     // Track B (§4.4)
  readonly events: UiPluginEventsApi; // Track B (§4.4)
  readonly contract: number;
  readonly client: ScopedClient;
  navigate(to: string): void;
  toast(message: string, kind?: "info" | "error"): void;
  readonly theme: { readonly mode: "light" | "dark" };
  readonly store: PluginStore;
};

export type UiModuleFactory<P = Record<string, unknown>> = (api: UiPluginApi) => ReactNode | ComponentType<P>;

export const defineUiModule = <P = Record<string, unknown>>(factory: UiModuleFactory<P>): UiModuleFactory<P> => factory;
```

How `ModuleEntry.tsx` renders `made` without breaking Contract 5–9 plugins:

1. `ModuleEntry` accepts an optional `slotProps?: Readonly<Record<string, unknown>>` and `headless?: boolean`.
2. In `Ready` (`ModuleEntry.tsx:202-209`):
   - `const made = useMemo(() => (factory as (given: ModuleApi) => unknown)(api), [factory, api]);`
   - If `typeof made === "function"`, call `createElement(made as ComponentType<Record<string, unknown>>, slotProps ?? {})`. A Contract 5–9 component `() => <MyPanel />` simply ignores the extra props argument in JavaScript/React; a Contract 10 component `(props: UiSidebarHeaderProps) => ...` receives `{ query, setQuery, sort, toggleSort, projectId, sessionId, dragProps, BuiltIn }`.
   - If `made` is already a `ReactNode` (e.g. `defineUiModule((api) => <div>Hello</div>)`), render `made` directly as today.
3. **Wrapper sizing & geometry safety**:
   - Today `Ready` always wraps `{body}` in `<div className="ui-plugin-${plugin}" data-ui-module={plugin}>{body}</div>`. Inside a flex row of height `--chrome-height` (`SidebarHeader`), an unstyled block `<div>` without flex classes shrinks or breaks `w-full` children!
   - Fix:
     - For `headless` (`app.hold`), render `{body}` with no wrapper `<div>`.
     - For inline/token chrome slots (`app.sidebar.header`, `app.sidebar.footer`, `chat.header`, `chat.header.actions`), apply `className={cn("ui-plugin-" + plugin, "contents")}` (`display: contents`) or `"flex min-w-0 flex-1 items-center"` for token replacements so flex geometry and `--chrome-height` (40px) / `--chrome-control-height` (32px) pass straight through without introducing an intermediate non-flex block box.

#### Shared `ReplaceableTokenSlot` helper (`apps/agent-harness-app/src/slots/ReplaceableTokenSlot.tsx`)

Extract the battle-tested fallback logic of `ReplaceableComposer` (`ComposerSlot.tsx:29-52`) into a shared component used by `SidebarHeaderSlot`, `ChatHeaderSlot`, and `ReplaceableComposer`:

- Resolves the winning replacement (`replaces === builtinId`, lowest `priority`, tie-broken by `order` then `id`) and reports any losing replacements to `ignoredReplacements` (for Settings > Extensions diagnostics).
- Constructs a stable memoized `BuiltIn` component bound to the live default props (`const BuiltIn = useCallback((overrides) => <DefaultImpl {...model} {...overrides} />, [model])`) so `<props.BuiltIn />` works both with zero props (`<props.BuiltIn />`) and with selective prop overrides (`<props.BuiltIn query={...} />`).
- Wraps the winning plugin render in `<ErrorBoundary key={winner.id}>`:
  - If the plugin throws during render or renders empty (`null` / `false` / `undefined`), records a crash via `EntryPlaceholder` (`crashed`), renders `<DefaultImpl {...model} />` immediately alongside a compact non-blocking crash pill (or falls back silently to `<DefaultImpl {...model} />` in 40px header chrome while surfacing the crash notice in `SessionNotices`), guaranteeing the user never loses session search or chat navigation!

### 3.4 `SidebarFrame.tsx` architecture & App Chrome Geometry invariants

Current `SidebarFrame.tsx:37-62` renders:
1. `<SidebarHeader {...dragRegionProps(frame, "deep")}>` containing `<input type="search">` + `<SortButton />`
2. `<FadeScroll data-slot="sidebar-chats">`
3. `{projects ? <SidebarFooter data-project-selector-row><ProjectSelector /></SidebarFooter> : null}`
4. `<SidebarFooter><AccountUsageButton /></SidebarFooter>`
5. `<SidebarFooter><NavBar routes={routes} /></SidebarFooter>`

With Contract 10, `SidebarFrame.tsx` + `Builtins.tsx` evolve cleanly:

1. **Register built-in token**: `Builtins.tsx` registers `{ slot: UiSlot.AppSidebarHeader, id: "app/sidebar.header", order: 0, replaceable: true, label: "Sidebar header", render: () => null }` and `{ slot: UiSlot.ChatHeader, id: "app/chat.header", order: 0, replaceable: true, label: "Chat header", render: () => null }`.
2. **Default `BuiltInSidebarHeader`**:
   - Renders inside `<SidebarHeader data-slot="sidebar-header" {...dragRegionProps(frame, "deep")}>` (`h-(--chrome-height) shrink-0 items-center px-1`, 40px).
   - Contains the search `<label>` + `<input type="search" data-tauri-drag-region="false" className="h-(--chrome-control-height) ...">`, followed by **inline additive contributions** (`button` and `badge` entries of `app.sidebar.header` without `replaces`), followed by `<SortButton />`.
   - Every interactive element inside a custom or wrapped header (`button`, `input`, `a`, `[role="button"]`, `[data-ui-button]`) carries or inherits non-drag behavior; we also explicitly document `props.dragProps` (`{ "data-tauri-drag-region": "deep" }` when `frame.kind === "custom"`, `{}` otherwise) and enforce `data-tauri-drag-region="false"` on SDK interactive controls inside chrome slots so Tauri frameless window dragging on empty header pixels and button clicking both work reliably on Windows 11.
   - If any additive `module` entries exist on `app.sidebar.header` (without `replaces`), each renders in its own bounded `<div data-slot="sidebar-header-addon" className="flex h-(--chrome-height) shrink-0 items-center overflow-hidden border-b px-1">` row immediately below `<SidebarHeader>`, obeying `AGENTS.md`: *"Multiple stacked rows each retain the row height. Keep rows bounded and nonwrapping, with truncation or accessible scrolling for overflow."*
3. **Token replacement (`replaces: "app/sidebar.header"`)**:
   - When an active plugin replaces `app/sidebar.header`, `SidebarHeaderSlot` passes `UiSidebarHeaderProps` (`{ query, setQuery, sort, toggleSort, projectId, sessionId: currentId, dragProps, BuiltIn }`) to the winning module inside `<SidebarHeader data-slot="sidebar-header" {...dragRegionProps(frame, "deep")}>`.
   - Because `<SidebarHeader>` retains `min-h-(--chrome-height) shrink-0`, a wrapper plugin that animates `<props.BuiltIn />` preserves the exact 40px row height and 32px control height automatically.
4. **Sibling `app.sidebar.footer` slot**:
   - Rendered between `FadeScroll` (`data-slot="sidebar-chats"`) and the `ProjectSelector` footer row: each active entry in `app.sidebar.footer` renders inside `<SidebarFooter data-slot="sidebar-footer-addon" className="border-t">` (`h-(--chrome-height)` 40px for `button`/`badge`/`module` chrome bars, or bounded `max-h-40 overflow-y-auto` for `panel`).

### 3.5 Stable `data-slot` Chrome Landmarks & Self-Describing Docs

Plugins using `app.hold` (CSS rules in `module.css` or Web Animations API `document.querySelector('[data-slot="sidebar-header"]')?.animate(...)`) need a **guaranteed, versioned contract of non-protected DOM landmarks** so authors and agents never scrape fragile Tailwind classes.

#### Single source of truth in `packages/protocol/src/wire/Ui.ts`

Define `UiLandmarkId` and `UI_LANDMARKS` in `packages/protocol/src/wire/Ui.ts` (mirrored to `Mirror.generated.ts` and tested by a DOM landmark contract test in `tests/app/Landmarks.test.tsx`):

| `data-slot` value | Owner file | Element & role | Geometry / notes |
|---|---|---|---|
| `"shell-navigation"` | `apps/agent-harness-app/src/layout/ShellNavigation.tsx:62` | `<nav>` leftmost rail | Already present (`data-expanded`). Protected Settings link lives in its footer. |
| `"sidebar"` | `apps/agent-harness-app/src/components/ui/sidebar.tsx:221` | Left sidebar root | Already present (`data-state="expanded\|collapsed"`). |
| `"sidebar-header"` | `apps/agent-harness-app/src/components/ui/sidebar.tsx:346` | `<SidebarHeader>` top row | Already present (`--chrome-height` 40px). Hosts `app.sidebar.header`. |
| `"sidebar-header-addon"` | `apps/agent-harness-app/src/features/sidebar/SidebarFrame.tsx` | Stacked additive module row | Added when additive `module` entries exist on `app.sidebar.header`. |
| `"sidebar-chats"` | `apps/agent-harness-app/src/features/sidebar/SidebarFrame.tsx:53` | `<FadeScroll>` session list | Already present. |
| `"sidebar-footer-addon"` | `apps/agent-harness-app/src/features/sidebar/SidebarFrame.tsx` | `<SidebarFooter>` plugin row | Added when `app.sidebar.footer` has entries. |
| `"sidebar-project"` | `apps/agent-harness-app/src/features/sidebar/SidebarFrame.tsx:56` | `<SidebarFooter>` project row | Added on the project footer wrapper (inner row keeps `data-slot="project-selector-row"` for existing tests). |
| `"sidebar-account"` | `apps/agent-harness-app/src/features/sidebar/SidebarFrame.tsx:59` | `<SidebarFooter>` usage row | Added on `<AccountUsageButton />` footer wrapper. |
| `"sidebar-nav"` | `apps/agent-harness-app/src/features/sidebar/SidebarFrame.tsx:60` | `<SidebarFooter>` bottom nav | Added on `<NavBar />` footer wrapper. |
| `"chat-header"` | `apps/agent-harness-app/src/screens/chat/ChatScreen.tsx:504` | `<header className="chat-header">` | Added (`--chrome-height` 40px). Hosts `chat.header` & `chat.header.actions`. |
| `"pane-tabbar"` | `apps/agent-harness-app/src/features/layout/DockChrome.ts` | Dockview `.dv-tabs-and-actions-container` | Added alongside `applyDockDragRegions` (`--chrome-height` 40px). |
| `"right-sidebar-header"` | `apps/agent-harness-app/src/features/surfaces/RightSidebar.tsx:135` | Right column top row | Already present (`--chrome-height` 40px). |

#### Automatic exposure in `packages/plugin-ui/src/Docs.ts`

Extend `uiPluginDocTopics()` and `uiPluginDocs(topic)` in `packages/plugin-ui/src/Docs.ts`:
- Add topic `"landmarks"`: renders `# Shell landmarks (data-slot)` directly from `UI_LANDMARKS` (`[data-slot="<id>"]`, area, description, `since`, and safe CSS/WAAPI guidelines: respect `prefers-reduced-motion: reduce`, never `display: none` or `pointer-events: none` on `[data-window-controls]` or protected surfaces).
- Update `uiPluginContractMarkdown("app.hold")` and `uiPluginContractMarkdown("app.sidebar.header")` so `CONTRACT.md` written by `scaffold` documents both `UiSidebarHeaderProps` (`BuiltIn`) and the `landmarks` table automatically.

### 3.6 Worked End-to-End Example: Animating the Left Sidebar Header

An installed plugin `aurora-header` can animate and enhance the left sidebar header in **18 lines of TSX** without touching app source, either by wrapping `<props.BuiltIn />` via `replaces: "app/sidebar.header"` or via `app.hold` CSS/Web Animations:

#### `ui.plugin.json` (or `ui` block in unified `plugin.json`)
```json
{
  "id": "aurora-header",
  "name": "Aurora Sidebar Header",
  "version": "0.1.0",
  "contract": 10,
  "manifestVersion": 1,
  "source": "workspace",
  "entries": [
    {
      "id": "aurora-header.header",
      "slot": "app.sidebar.header",
      "replaces": "app/sidebar.header",
      "order": 10,
      "priority": 0,
      "kind": "module",
      "title": "Aurora Sidebar Header",
      "entry": "module.js",
      "css": "module.css",
      "requires": { "contract": 10, "scope": [] }
    },
    {
      "id": "aurora-header.hold",
      "slot": "app.hold",
      "order": 10,
      "kind": "module",
      "title": "Aurora Ambient Pulse",
      "entry": "module.js",
      "css": "module.css",
      "export": "ambientHold",
      "requires": { "contract": 10, "scope": [] }
    }
  ]
}
```

#### `src/style.css`
```css
@keyframes aurora-sheen {
  0%, 100% { background-position: 0% 50%; }
  50% { background-position: 100% 50%; }
}

.aurora-wrap {
  position: relative;
  display: flex;
  align-items: center;
  width: 100%;
  height: var(--chrome-height);
  border-radius: var(--radius-md);
  background: linear-gradient(110deg, transparent 20%, color-mix(in oklch, var(--sidebar-primary) 14%, transparent) 50%, transparent 80%);
  background-size: 220% 100%;
  animation: aurora-sheen 6s ease-in-out infinite;
}

@media (prefers-reduced-motion: reduce) {
  .aurora-wrap { animation: none; }
}
```

#### `src/index.tsx`
```tsx
import { useEffect } from "react";
import { Badge, defineUiModule, type UiSidebarHeaderProps } from "@agent-harness/ui-sdk";
import "./style.css";

// Mechanism 1: Component token wrapper around <props.BuiltIn />
export default defineUiModule<UiSidebarHeaderProps>((_api) => function AuroraHeader(props) {
  const { BuiltIn, query, dragProps } = props;
  return (
    <div className="aurora-wrap" {...dragProps}>
      <BuiltIn {...props} />
      {query.length > 0 ? (
        <Badge data-tauri-drag-region="false" className="ml-1 shrink-0 text-[10px]">
          {query.length}
        </Badge>
      ) : null}
    </div>
  );
});

// Mechanism 2: Headless app.hold driving Web Animations API on stable [data-slot] landmarks
export const ambientHold = defineUiModule((_api) => function AuroraHold() {
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const nav = document.querySelector<HTMLElement>('[data-slot="sidebar-nav"]');
    const anim = nav?.animate(
      [{ borderTopColor: "var(--sidebar-border)" }, { borderTopColor: "var(--sidebar-ring)" }, { borderTopColor: "var(--sidebar-border)" }],
      { duration: 4000, iterations: Infinity },
    );
    return () => anim?.cancel();
  }, []);
  return null;
});
```

---

## 4. Track B — Unifying Cordis Backend + `agh-ui` Frontend & Installed-App Self-Compilation

### 4.1 Architectural Option Comparison: Unified Manifest vs Dual Manifests

We evaluated two folder designs for full-stack plugins:

| Criterion | Option 1: Single `plugin.json` with optional `ui` facet block (**Recommended**) | Option 2: Co-located `plugin.json` + `ui.plugin.json` in one folder |
|---|---|---|
| **Single source of truth** | `id`, `title`, `description`, `version`, `author`, `capabilities` and `ui` (`contract`, `entries`) live in one `plugin.json` validated once. Zero drift between backend `id`/`version` and frontend `id`/`version`. | Duplicate `id`, `name`/`title`, `version`, `engines`/`min_host_version` across two JSON files; partial edits cause version skew. |
| **Pi Roam alignment** | Matches Pi Roam's single `plugin.json` + `server.ts` + `web.tsx` repo model (`docs/writing-plugins.md` §1). | Splits every full-stack plugin author's mental model across two manifest schemas. |
| **Backward compatibility** | 100% compatible: (a) existing `packages/plugin-*` and community `plugin.json` files omit `ui` and parse identically; (b) standalone `ui.plugin.json` folders in `<appData>/ui-plugins/` continue to work untouched for pure-UI agent plugins and `ui_plugin_*` tools! | Requires teaching `EngineInstaller`, `PluginRelease.ts`, `Store.ts`, and `Plugins.ts` to cross-reference a sibling file and reconcile two `.status` / `installed.json` records. |
| **Release & integrity sealing** | `scripts/PluginRelease.ts` and `agha plugins check/apply` emit one release directory (`plugin.json`, `index.js`, `web.js`, `web.css`) with per-asset sha256 hashes sealed inside `plugin.json` (or `EngineInstaller` release inspection). | Needs two integrity mechanisms (`ui.plugin.json` `integrity` excluding `.status`, vs `EngineInstaller` `assetSha256` over `index.js`). |

**Decision — Recommend Option 1 (`plugin.json` with optional `ui` facet), while retaining pure `ui.plugin.json` support.**
- Every full-stack plugin (and any UI-only plugin authored in the new repo layout) uses **one `plugin.json`**.
- Pure `ui.plugin.json` folders in `<appData>/ui-plugins/` remain 100% supported as a first-class subset: `packages/plugin-ui/src/Store.ts` accepts *either* `ui.plugin.json` (legacy/UI-only manifest) *or* `plugin.json` with a `ui` block.

### 4.2 Unified Full-Stack Folder Layout & `plugin.json` Schema

#### Source repository / workspace layout
```text
my-fullstack-plugin/
  plugin.json          # Single manifest: metadata, capabilities, data collections, and optional ui facet
  package.json         # type: "module"; devDependencies on @agent-harness/kernel, @agent-harness/ui-sdk
  tsconfig.json        # Generated / checked against packaged sdk declarations
  CHANGELOG.md         # Version notes
  README.md            # Human & catalogue docs
  sdk.d.ts             # Generated read-only types (@agent-harness/ui-sdk + typed full-stack helpers)
  CONTRACT.md          # Generated read-only slot, landmark, and capability contract
  src/
    server.ts          # Optional Cordis backend entry (or src/index.ts): export default definePlugin(...)
    web.tsx            # Optional browser UI entry: export default defineUiModule(...)
    style.css          # Optional stylesheet imported by src/web.tsx
```
A plugin folder may have:
- **Server-only** (`src/server.ts` or `src/index.ts`, no `ui` block in `plugin.json`) — identical to today's `packages/plugin-*` and community plugins.
- **UI-only** (`ui` block in `plugin.json` + `src/web.tsx` or declarative `entries`, no `entry` / `src/server.ts`, or legacy `ui.plugin.json`) — needs no Cordis fiber; mounted directly by `ui-plugins`.
- **Full-stack** (`entry` / `src/server.ts` **and** `ui` block + `src/web.tsx`) — backend runs on Cordis in Bun, frontend runs in WebView2 over `agh-ui://`.

#### Extended `plugin.json` schema (`packages/kernel/src/Manifest.ts` + `packages/protocol/src/wire/UiPlugin.ts`)

All keys follow `AGENTS.md` wire `snake_case`:

```json
{
  "id": "pomodoro-focus",
  "title": "Pomodoro Focus",
  "description": "Focus timer with durable session history, /pomodoro command, agent tool, and animated sidebar header.",
  "version": "0.1.0",
  "min_host_version": "0.1.0",
  "author": "Acme",
  "repo": "github:acme/pomodoro-focus",
  "category": "other",
  "experimental": false,
  "entry": "index.js",
  "capabilities": [
    "contribute_tools",
    "contribute_commands",
    "contribute_ui",
    "data:timers",
    "events_publish"
  ],
  "data": {
    "collections": [
      { "name": "timers", "api": "read_write", "scopes": ["user", "project"] }
    ]
  },
  "ui": {
    "contract": 10,
    "source_entry": "src/web.tsx",
    "entries": [
      {
        "id": "pomodoro-focus.header",
        "slot": "app.sidebar.header",
        "order": 200,
        "kind": "module",
        "title": "Focus Timer",
        "entry": "web.js",
        "css": "web.css",
        "requires": {
          "contract": 10,
          "scope": ["plugin_data:read", "plugin_data:write", "events:read"]
        }
      }
    ]
  },
  "integrity": "sha256:..."
}
```

Key validation invariants enforced by `parsePluginManifest` (`Manifest.ts`) and `validateFullstackPlugin` (`plugin-ui/src/Check.ts`):

1. **Capability consistency**: If `plugin.json` has both `entry` (a Cordis backend) and `ui` (a UI facet), `capabilities` **must** include `"contribute_ui"`, and `checkManifestAgainstCode` verifies `definePlugin({ name, capabilities })` matches `plugin.json`.
2. **Entry ID prefixing**: Every `ui.entries[i].id` must start with `"<id>."` (matching `uiPluginStructureProblems` in `UiPlugin.ts:174`).
3. **Asset confinement**: `entry` (`index.js`) and `ui.entries[*].entry` / `css` (`web.js`, `web.css`) must be relative paths inside the plugin folder with no `..`, no leading `/`, and no symlinks.
4. **Build isolation guard**: `Build.ts` (`buildUiModule`) continues to forbid `@agent-harness/kernel`, `@agent-harness/client-sdk`, `@tauri-apps/*`, `react-dom` and `node:*` in `src/web.tsx`; conversely, a new bundler check in `PluginRelease.ts` / `Check.ts` forbids importing `@agent-harness/ui-sdk` inside `src/server.ts` with a clear message (`"src/server.ts runs in the Bun host, not the browser: move UI components to src/web.tsx"`).

### 4.3 Serving Full-Stack UI Assets over `agh-ui://` Without Duplicating Folders

Today, Tauri's `serve_ui_file` (`apps/agent-harness-app/src-tauri/src/lib.rs:94-119`) only resolves `/<plugin>/<file>` inside `<data_dir>/ui-plugins/<plugin>/<file>`. Meanwhile:
- Local/agent plugins live in `<data_dir>/ui-plugins/<id>/`.
- Community plugins installed via `EngineInstaller` (`packages/plugin-marketplace/src/Engine.ts:255`) live in `<data_dir>/plugins/engine-cache/<id>/<version>/`.

**How we unify serving cleanly and securely:**

1. **Release & `EngineInstaller` multi-asset support**:
   - `scripts/PluginRelease.ts` detects `manifest.ui`: after bundling `src/server.ts` → `index.js` (`target: "bun"`, `@agent-harness/*` external), it invokes `buildUiModule({ entry: join(folder, manifest.ui.sourceEntry ?? "src/web.tsx"), outFile: "web.js", cssOutFile: "web.css", outDir: releaseDir })`, writes `web.js` (and `web.css`), and seals `sha256` digests for every release asset into `plugin.json` (`assets: { "index.js": "<sha256>", "web.js": "<sha256>", "web.css": "<sha256>" }`).
   - `EngineInstaller.fetchRelease` (`packages/plugin-marketplace/src/Engine.ts:174-230`) continues to reject `package.json`, downloads `plugin.json`, `manifest.entry` (`index.js`), and every `web.js` / `web.css` file declared in `manifest.ui.entries`, verifying each file's sha256 and computing a combined canonical tree sha256 (`inspected.sha256`) so `needs_trust` pins **every byte** of both backend and frontend code!
2. **Atomic UI bundle staging into `<data_dir>/ui-plugins/<id>/` (zero Rust protocol surface expansion)**:
   - Look closely at `lib.rs:60-83` (`resolve_ui_file`): it intentionally restricts `agh-ui://` to a single canonicalized root (`<data_dir>/ui-plugins`), rejecting symlinks, non-`.js`/`.css` extensions, and files > 2 MB, and `lib.rs` is in `PROTECTED_PATHS`.
   - Instead of widening `lib.rs` to search multiple cache trees or follow symlinks, the host's **Full-Stack Plugin Coordinator** (`packages/host/src/FullstackPlugins.ts`) uses `<data_dir>/ui-plugins/<id>/` as the single canonical serving directory for all user/workspace full-stack plugins and stages a verified read-only UI asset projection (`web.js`, `web.css`, `.owner-community`) into `<data_dir>/ui-plugins/<id>/` whenever a community full-stack plugin is installed/updated, and removes it on uninstall!
   - Even better: for **Cordis UI registration**, when a plugin has *both* `entry` (`index.js`) and `ui`, **who registers the `ctx.ui` entries?**
     - If `ui-plugins` *also* registered them under owner `ui-plugins`, the entry IDs would be `ui-plugins/<id>.<entry>` while the Cordis fiber's owner is `<id>`!
     - **Clean ownership rule**:
       - A **UI-only** folder in `<data_dir>/ui-plugins/<id>/` (has `ui.plugin.json`, or `plugin.json` with `ui` and **no** `entry`) is owned and registered by `ui-plugins` (`ui-plugins/<id>.<entry>`), exactly as today.
       - A **Full-Stack** folder (has `plugin.json` with **both** `entry` and `ui`) has `.fullstack` in its folder metadata: `ui-plugins` skips registering its `ctx.ui` entries directly; instead, the host's `FullstackPluginRuntime` mounts its Cordis row (`id: "<id>"`, `source: "agent" | "path" | "marketplace"`) and registers its `ui.entries` **on the plugin's own Cordis `ctx` during `apply`** (behind `PluginCapability.ContributeUi`), while `agh-ui://localhost/<id>/web.js?v=<hash>` serves `web.js` from `<data_dir>/ui-plugins/<id>/web.js`!
     - **Why this ownership rule is a huge win**:
       1. When the Cordis fiber of `<id>` unmounts (disabled, killed by `plugins.kill`, revoked capability, community gate switched to `restricted`, or safe mode), Cordis's `ctx.effect` disposer **automatically removes every `ctx.ui` entry** in the exact same tick as its tools, hooks, commands, and event listeners!
       2. In Settings > Extensions (`PluginManager.ts:109`), `plugins.list` and `ui.contributions.list` share the exact owner `id` (`<id>`), so `mergePlugins` merges the backend capabilities, `ctx.data` collections, and UI slot entries into **one unified card** with zero duplicate rows!

### 4.4 Cross-Surface Communication (`server.ts` ↔ `web.tsx`) & Unified Trust Approval

How `src/server.ts` and `src/web.tsx` talk to each other out of the box without manual `config/plugins.desktop.yaml` edits:

1. **Declarative `apiAllow` for `ctx.data` collections**:
   - Today in `packages/plugin-data/src/DataService.ts:207-210`, `apiLevel(plugin, collection)` checks `this.apiAllow.has("*") || this.apiAllow.has("${plugin}/${collection}")`, where `apiAllow` is a static array in `config/plugins.desktop.yaml:17` (`["notes-data/notes", "code-review/reviews", ...]`). That meant an installed user or community plugin could **never** expose its `ctx.data` collection to its own `web.tsx` over `api.client.pluginData.*` without editing `plugins.desktop.yaml`!
   - **Fix in `DataService.ts`**:
     - A collection whose manifest declares `api: "read"` or `api: "read_write"` **and** whose owning plugin holds the effective granted capability `data:<collection>` + `contribute_ui` (checked via `kernel.lookupGuard(plugin)`) is automatically permitted at its declared `manifest.api` level!
     - Operators retain an explicit `apiDeny?: readonly string[]` (and `apiAllow` remains supported for headless core plugins like `notes-data` that do not declare `contribute_ui`).
     - Tenant and scope access checks in `packages/host/src/methods/PluginData.ts:58-84` (`mayUse` checking `user`, `global`, `project`, `session` permissions) and `METHOD_SCOPES` (`plugin_data:read`, `plugin_data:write`) remain 100% enforced!
2. **Typed `api.data` & `api.events` helpers on `UiPluginApi` (`packages/ui-sdk/src/index.ts` & `ModuleEntry.tsx`)**:
   - While `api.client.pluginData.*` works whenever `requires.scope` lists `"plugin_data:read"` / `"plugin_data:write"`, raw wire calls require passing `{ plugin: "<id>", collection: "<name>", ... }` and manual cursor/JSON filter serialization.
   - `ModuleEntry.tsx` binds two ergonomic, plugin-scoped helpers onto `api` (using the existing `pluginCollection` logic from `apps/agent-harness-client-sdk/src/PluginData.ts` over the plugin's `scopedClient`, so `requires.scope` is still strictly enforced!):
     - `api.data.collection<T>(name)`: pre-binds `plugin` to the current UI module's plugin `id`! Offers `.get(id, scope?)`, `.list(options?)`, `.query(options?)`, `.create(data, scope?)`, `.update(id, patch, opts?)`, `.delete(id, scope?)` — throwing the exact `ScopedClient` message (`api.data.collection("timers").create needs scope plugin_data:write; add it to requires.scope in plugin.json`) if the scope was omitted.
     - `api.events.subscribe(topics, handler)`: subscribes to matching `plugin.<id>.*` change wakes (via the app's existing single multiplexed event-bus connection rather than opening a new WebSocket per widget!), filtered strictly to `plugin.<thisPluginId>.**` unless `"events:read"` is in `requires.scope`. When `server.ts` writes a record via `ctx.data` or calls `ctx.pluginEvents.publish("plugin.<id>.tick", payload)`, `web.tsx` receives the wake immediately and invalidates/updates its state!
3. **Custom actions / RPC commands**:
   - For imperative commands (e.g., starting a background job in `server.ts`), `server.ts` registers a command (`ctx.commands.register("<id>:start", ...)`) or agent tool (`ctx.tools.register(...)`); `web.tsx` invokes `api.client.commands.run({ sessionId, command: "<id>:start", arguments })` (when `"turns:run"` is in `requires.scope`) or writes a command document into `api.data.collection("timers")` (which triggers an in-process reaction or `ctx.pluginEvents` listener in `server.ts` without needing `"turns:run"`!).
4. **Unified Trust & Capability Approval (`needs_trust` + `builtin:ui_install_gate`)**:
   - Installing or updating a full-stack plugin presents **one combined approval prompt** covering:
     1. Backend Cordis capabilities (`capabilities` in `plugin.json`, e.g. `contribute_tools`, `data:timers`, `events_publish`).
     2. Frontend UI slots, replacements (`replaces: "app/sidebar.header"`), and `requires.scope` (`plugin_data:read`, `plugin_data:write`).
     3. The pinned combined `sha256` hash of `plugin.json` + `index.js` + `web.js` + `web.css`.
   - When the person approves once (either in the Community/Extensions install dialog via `trusted: true` + `autoGrantApproved: true` or via the `builtin:ui_install_gate` tool approval prompt for agent-authored workspace plugins), the host atomically records the `PluginGrants` for that `bundleHash` and installs the UI assets, avoiding a confusing two-step "installed but every capability failed with `capability_denied`" UX.

### 4.5 Full-Stack Plugin Lifecycle State Machine

In compliance with `AGENTS.md`, one discriminated union `FullstackPluginState` and pure reducer `reduceFullstackPlugin(state, event)` in `packages/host/src/FullstackPluginState.ts` owns the combined lifecycle of a full-stack plugin. UI flags (`enabled`, `servingUi`, `servingBackend`, `actions`) are derived purely from this state — never from loose booleans.

#### States (`FullstackPluginPhase`)

```ts
export const FullstackPluginPhase = {
  Uninstalled: "uninstalled",
  AwaitingTrust: "awaiting_trust",
  InstalledDisabled: "installed_disabled",
  Preview: "preview",
  Active: "active",
  DegradedUiCrashed: "degraded_ui_crashed",
  Failed: "failed",
} as const;
export type FullstackPluginPhase = (typeof FullstackPluginPhase)[keyof typeof FullstackPluginPhase];

export type FullstackFailureStage = "validate" | "grants" | "backend_apply" | "ui_register";

export type FullstackPluginState =
  | { readonly phase: typeof FullstackPluginPhase.Uninstalled }
  | {
      readonly phase: typeof FullstackPluginPhase.AwaitingTrust;
      readonly version: string;
      readonly sha256: string;
      readonly capabilities: readonly string[];
      readonly uiScopes: readonly string[];
      readonly previous: typeof FullstackPluginPhase.Uninstalled | typeof FullstackPluginPhase.InstalledDisabled | typeof FullstackPluginPhase.Active;
    }
  | { readonly phase: typeof FullstackPluginPhase.InstalledDisabled; readonly version: string; readonly sha256: string }
  | { readonly phase: typeof FullstackPluginPhase.Preview; readonly version: string; readonly sha256: string; readonly hasBackend: boolean }
  | { readonly phase: typeof FullstackPluginPhase.Active; readonly version: string; readonly sha256: string; readonly hasBackend: boolean }
  | {
      readonly phase: typeof FullstackPluginPhase.DegradedUiCrashed;
      readonly version: string;
      readonly sha256: string;
      readonly crashReason: string;
      readonly crashes: number;
    }
  | {
      readonly phase: typeof FullstackPluginPhase.Failed;
      readonly version: string | null;
      readonly stage: FullstackFailureStage;
      readonly reason: string;
    };
```

#### Transition Table (`reduceFullstackPlugin`)

| Current State | Event | Guard / Condition | Next State | Atomic Host & UI Actions |
|---|---|---|---|---|
| `uninstalled` | `StageInstall(pkg)` | Hash or capabilities unapproved | `awaiting_trust` | Keep nothing on disk; return `needs_trust` summary (capabilities + UI slots/scopes + `sha256`). |
| `uninstalled` | `InstallApproved(pkg, mode)` | `mode === "disabled"` | `installed_disabled` | Write sealed files + `.status`; record grants for `sha256`; mount neither fiber nor UI. |
| `uninstalled` \| `awaiting_trust` | `InstallApproved(pkg, "preview")` | Valid & approved | `preview` | Write sealed files; record grants; mount Cordis fiber (`server.ts`) + register `ctx.ui` entries with `status: "preview"` (visible only in preview-opted windows). |
| `uninstalled` \| `awaiting_trust` \| `installed_disabled` \| `preview` | `Activate` / `InstallApproved(pkg, "active")` | `server.ts` `apply()` succeeds | `active` | Mount Cordis fiber (`server.ts`); register `ctx.ui` entries with `status: "active"`; emit `ui_changed` + `PluginEnabled`. |
| `awaiting_trust` | `DeclineTrust` | — | `state.previous` | Discard staged metadata; previous active/disabled version (if any) continues untouched. |
| `preview` \| `active` | `BackendApplyFailed(err)` | `server.ts` throws in `apply()` or `checkManifestAgainstCode` fails | `failed` (`stage: "backend_apply"`) | **Atomic rollback**: dispose partial Cordis fiber (removing all tools, hooks, **and** `ctx.ui` entries); **no orphaned UI module is served** against a dead backend! |
| `preview` \| `active` | `UiCrashLimitReached(err)` | `web.tsx` hits 3-strike limit in `Crashes.ts` | `degraded_ui_crashed` (if `hasBackend`) or `installed_disabled` (if UI-only) | Unregister `ctx.ui` entries and unlink `<link data-ui-plugin>` stylesheet so broken UI falls back to built-in shell immediately; **Cordis backend fiber (`server.ts`, `ctx.data`, in-flight turn tools) stays alive** so running agent turns do not crash mid-tool-call! Settings > Extensions shows `"UI turned off after 3 crashes"` with **Retry UI** and **Disable plugin**. |
| `degraded_ui_crashed` | `RetryUi` / `Reapply(newSha)` | Person clicks Retry UI or applies a fix | `active` | Reset crash bucket in `Session.ts`; re-register `ctx.ui` entries (and hot-swap `Reloader` bundle if `sha256` changed). |
| `active` \| `preview` \| `degraded_ui_crashed` | `Disable` / `CapabilityRevoked` / `SafeModeOn` / `CommunityRestricted` | — | `installed_disabled` | Drain/dispose Cordis fiber **and** unregister all `ctx.ui` entries atomically; `retainModules` unlinks CSS; files and `ctx.data` rows stay on disk. |
| `failed` | `Reapply(pkg)` | New build passes & `apply()` succeeds | `preview` or `active` | Clear `lastError`; mount new fiber + UI entries. |
| Any installed state | `Uninstall` | — | `uninstalled` | Record `versions` snapshot (for local/user plugins); dispose Cordis fiber; unregister `ctx.ui`; delete `<data>/ui-plugins/<id>` (and engine-cache folder if community); `ctx.data` collections stay disabled until explicit `purge`. |

#### Critical Invariants
1. **No half-mounted backend**: If `server.ts` fails `apply()`, `ctx.ui` entries are never served (`phase === "failed"`), preventing `web.tsx` from calling nonexistent collections or commands.
2. **UI crash does not kill in-flight turns**: If `web.tsx` throws 3 times in React (`UiCrashLimitReached`), transitioning to `degraded_ui_crashed` detaches only the `ctx.ui` entries while keeping the Cordis fiber intact until the operator disables or updates the plugin (for UI-only plugins with `hasBackend === false`, 3 crashes transitions straight to `installed_disabled`, preserving today's exact behavior).
3. **Single switch in Settings**: Disabling or uninstalling in Settings > Extensions tears down **both** the Cordis fiber and the `agh-ui` slots in one transaction.
4. **Stale events ignored**: Any `UiCrashLimitReached` arriving for an old `sha256` or after `Disable` / `Uninstall` is a no-op (`changed: false`).

### 4.6 Installed Desktop Self-Compilation (`bundle-safety` Checklist)

An installed desktop app on Windows (managed desktop: `runtime/bun.exe` + `engine/engine.js`) or macOS/Linux (compiled sidecar `binaries/agent-harness-api` + `resources/`) has **no git checkout** and cannot assume `bun` or `tsc` is on the user's `PATH`. Yet an agent (`ui_plugin_write` / `ui_plugin_read` `op: "validate"`) or user (`agha plugins check/apply`) must be able to scaffold, typecheck, and bundle `.ts`/`.tsx`/`.css` extensions offline!

Every rule of `docs/BUNDLE_CONTRACT.md` applies:

#### 1. Eliminate `bun x tsc` network dependency (`packages/ui-sdk/src/BuildCli.ts`)
- **Bug today**: `BuildCli.ts:39` runs `Bun.spawn(["bun", "x", "tsc", "--noEmit", ...])`. On an offline or clean user PC without a cached global TypeScript package, `bun x` attempts to download `typescript` from npm, hangs or fails in restricted networks, and depends on `"bun"` being on `PATH`!
- **Fix**: Replace `bun x tsc` in `BuildCli.ts` with an **in-process programmatic TypeScript check** (`ts.createProgram` from a pre-bundled single-file `ui-sdk/typecheck-worker.js` or packaged `typescript/lib/typescript.js` + minimal `lib.es2022.d.ts` + `lib.dom.d.ts` + `@types/react/index.d.ts` + `sdk.d.ts` shipped inside `resources/ui-sdk/`).
  - Running `BuildCli.ts` under the shipped `bun.exe` executes both `buildUiModule` (`Bun.build` for browser `web.js`/`module.js` + `module.css` — and `Bun.build({ target: "bun", external: ["@agent-harness/*", "@deepseek-ai/cordis", "zod"] })` for `server.ts` → `index.js`!) **and** `ts.getPreEmitDiagnostics(program)` in a single hidden child process in `< 400 ms` with **zero network access** and **zero `node_modules` install required in the user's plugin workspace**!

#### 2. Stage `ui-sdk` in `PrepareManagedDesktop.ts` and `PrepareSidecar.ts`
- Create a shared packaging helper `scripts/PackageUiSdk.ts` (`packageUiSdk(root, outDir)`):
  - Copies into `<outDir>/ui-sdk/`:
    - `src/index.ts`, `src/Components.ts`, `src/Members.ts`, `src/Template.ts`, `src/Declarations.ts`, `src/Build.ts`, `src/BuildCli.ts` (or pre-bundled `BuildCli.js` so it has zero workspace imports)
    - `templates/module/`, `templates/composer/`, `templates/fullstack/` (new starter template with `plugin.json`, `src/server.ts`, `src/web.tsx`, `src/style.css`)
    - `types/react/index.d.ts`, `types/react/jsx-runtime.d.ts`, `types/react/csstype.d.ts`, `types/kernel/index.d.ts` (generated public declarations of `@agent-harness/kernel` for `server.ts` typechecking!), and `types/ts-lib/` (`lib.es2022.full.d.ts`, `lib.dom.d.ts`).
  - Total uncompressed size check: keep minimal declarations + bundled `BuildCli.js`; verify asset count and size against `ScriptInstall::artifacts` limits (`desktop_bootstrap.rs:38`: note `self.assets.len() <= 32` and `asset.bytes <= 64 MB` on `engine` closure!).
  - **CRITICAL `desktop_bootstrap.rs` / `PrepareManagedDesktop.ts` detail**:
    - Look at `apps/agent-harness-app/src-tauri/src/desktop_bootstrap.rs:38`: `ScriptInstall::artifacts` enforces `if self.assets.len() > 32 { return Err(failure()); }` on `engine.assets`!
    - Look at how `speech-engine` is packaged in `PrepareManagedDesktop.ts:66-76` and `desktop_installation.rs:28-40`: `speechFiles` live at `<stage>/speech-engine/...` (sibling of `engine/`, `driver/`, `runtime/`) and are included in the outer `version` directory sha256 (`PrepareManagedDesktop.ts:116`), **not** inside `engine.assets` (which is capped at 32 files and pinned one file handle per asset by `NormalClosure::pin_resources`)!
    - Therefore, `PackageUiSdk.ts` stages `ui-sdk/` at `<stage>/ui-sdk/...` (sibling of `speech-engine/`, `runtime/`, `engine/`), hashes `uiSdkFiles` into the `version` sha256 (`PrepareManagedDesktop.ts:116`) and verifies them in the `existsSync(versionRoot)` loop (`PrepareManagedDesktop.ts:120`), keeping `engine.assets.len()` well below 32!
    - On macOS/Linux (`PrepareSidecar.ts` + `tauri.conf.json`), `packageUiSdk` copies into `apps/agent-harness-app/src-tauri/resources/ui-sdk/` and adds `"resources/ui-sdk/": "resources/ui-sdk/"` to `tauri.conf.json` `bundle.resources`.

#### 3. Deterministic `AGENT_HARNESS_UI_SDK_DIR`, `AGENT_HARNESS_UI_PLUGINS_DIR`, and `AGENT_HARNESS_BUN` resolution
- **Never use `import.meta.dir` in bundled engine code** (`docs/BUNDLE_CONTRACT.md` Rule 3; `tests/guards/BundleGuards.test.ts`).
  - Refactor `packages/ui-sdk/src/Template.ts` so `resolveUiSdkDir(options?: { sdkDir?: string; env?: EnvSource })` checks:
    1. Explicit `options.sdkDir` (passed from `DesktopProfile.ts` row options!).
    2. `env.AGENT_HARNESS_UI_SDK_DIR`.
    3. Throws a clear `UiSdkMissingError` naming the looked-up path and `AGENT_HARNESS_UI_SDK_DIR` instead of silently resolving relative to `B:\~BUN\root`. (Lower or keep `bundleDirLookup` ratchet in `tests/guards/ratchet-exceptions.json`!)
- **Deterministic Bun executable resolver** (`resolveBunExecutable` in `packages/plugin-ui/src/BunRuntime.ts`, mirroring `find_bun` in `apps/agent-harness-app/src-tauri/src/rebuild.rs:136` and `detectBun` in `packages/script-runner/src/Resolve.ts:104`):
  1. `env.AGENT_HARNESS_BUN` if set and points to an existing file.
  2. Explicit `options.bunPath` passed by `DesktopProfile.ts` (`join(resources, "..", "runtime", "bun.exe")` in managed desktop, where `ManagedDesktopEntry.ts` receives `resources = dirname(engine.js)` so `../runtime/bun.exe` is the exact pinned, reviewed `bun.exe`!).
  3. `process.execPath` when `basename(process.execPath)` is `bun` / `bun.exe`, or with `BUN_BE_BUN=1` when `typeof process.versions.bun === "string"` (compiled sidecar `agent-harness-api` acting as Bun runtime!).
  4. Search `PATH`, `BUN_INSTALL/bin`, `~/.bun/bin`, and `%APPDATA%/npm` in both `<dir>/bun(.exe)` and `<dir>/node_modules/bun/bin/bun(.exe)` layouts (never `.cmd` shims).
- **Wire `DesktopProfile.ts` (`apps/agent-harness-api/src/DesktopProfile.ts:38-54`)**:
  - Note: in `ManagedDesktopEntry.ts:19-22`, `import.meta.dir` is `<versionRoot>/engine`. Thus `resources` is `<versionRoot>/engine`, and `<versionRoot>` is `resolve(resources, "..")`, containing `runtime/bun.exe` and `ui-sdk/`.
  - In `desktopRows(dataDirectory, resourceDirectory)`:
    - `case "ui-plugins":` set `options.directory = join(data, "ui-plugins")`.
    - `case "ui-tools":` set `options.directory = join(data, "ui-plugins")`, `options.sdkDir = existsSync(join(resources, "ui-sdk")) ? join(resources, "ui-sdk") : join(resources, "..", "ui-sdk")`, and `options.bunPath = existsSync(join(resources, "..", "runtime", "bun.exe")) ? join(resources, "..", "runtime", "bun.exe") : undefined`.
  - Also ensure `process.env[UI_PLUGINS_DIR_ENV] ??= join(data, "ui-plugins")` and `process.env[UI_SDK_DIR_ENV] ??= options.sdkDir` are set in `DesktopProfile` / `Serve` so host methods `ui.plugins.*` (`packages/host/src/methods/UiPlugins.ts:74`, which read `process.env[UI_PLUGINS_DIR_ENV]`) work identically in managed desktop without relying on inherited outer environment variables (which `ManagedDesktopOuter.rs:36` intentionally clears with `command.env_clear()`!).
- **Child process hygiene (`docs/BUNDLE_CONTRACT.md` Rule 4)**:
  - `spawnRunner` in `packages/plugin-ui/src/Tools.ts:27` builds a minimal allow-listed environment via `buildEnv` (`SystemRoot`, `TEMP`, `TMP`, `BUN_BE_BUN` if needed, `AGENT_HARNESS_UI_SDK_DIR`, minimal `PATH` — never raw `process.env` spread), sets `windowsHide: true`, enforces the 60s deadline, and logs any non-zero build failure to `<data>/ui-plugins/.build.log`.

---

## 5. Ordered Vertical Implementation Slices

Each slice delivers one observable, end-to-end behavior across protocol, host/SDK, app, tests, and docs, keeping `bun run test:guards` and `bun run docs:check` green at every commit.

### Track A Slices — Shell Malleability (`m1` to `m4`)

#### Slice `m1` — Contract 10 protocol, generated mirror, and `data-slot` landmarks + docs
- **Observable behavior**: `UI_CONTRACT` is `10`; `app.hold`, `app.sidebar.header`, `app.sidebar.footer`, and `chat.header` validate in `UiEntry`; `data-slot` landmarks are present across shell chrome and documented by `ui_plugin_read { op: "docs", topic: "landmarks" }`.
- **Files touched**:
  - `packages/protocol/src/wire/Ui.ts` (`UI_CONTRACT = 10`, `UiSlotId`, `UI_SLOT_KINDS`, `UI_SLOT_SINCE`, `UI_SLOT_BINDINGS`, `UI_SLOT_CARDINALITY`, `REPLACEABLE_SLOTS`, `NO_SESSION_SLOTS`, `UiLandmarkId`, `UI_LANDMARKS`, `UiEntry` refinements for `app.hold` and non-hideable header tokens)
  - `scripts/GenerateUiMirror.ts` & `apps/agent-harness-app/src/slots/Mirror.generated.ts`
  - `packages/plugin-ui/src/Docs.ts` (topic `landmarks`, updated `slot:<id>` contract generation)
  - `apps/agent-harness-app/src/features/sidebar/SidebarFrame.tsx` (`data-slot="sidebar-project"`, `"sidebar-account"`, `"sidebar-nav"`)
  - `apps/agent-harness-app/src/screens/chat/ChatScreen.tsx` (`data-slot="chat-header"`)
  - `apps/agent-harness-app/src/features/layout/DockChrome.ts` (`data-slot="pane-tabbar"`)
- **Tests & verification gates**:
  - `tests/protocol/UiEntry.test.ts`: table-driven cases for `app.hold` (module-only, refuses `replaces`/`hidden`), `app.sidebar.header` (additive button/badge/module + `replaces: "app/sidebar.header"`, refuses `hidden: true`), `app.sidebar.footer`, `chat.header`, and `UI_PROTECTED_BUILTINS` refusal.
  - `tests/plugins/UiDocs.test.ts`: verifies `uiPluginDocs("landmarks")` and `uiPluginDocs("slot:app.sidebar.header")` match `UI_LANDMARKS` and `uiSlotCatalog()`.
  - `tests/app/Landmarks.test.tsx`: renders `Shell` and asserts every `UI_LANDMARKS` `data-slot` exists on its expected semantic element.
  - Gate: `bun run gen:ui-mirror --check && bun test tests/protocol/UiEntry.test.ts tests/plugins/UiDocs.test.ts tests/app/Landmarks.test.tsx`.

#### Slice `m2` — `app.hold` lifecycle host, CSS lifetime, and 3-strike crash isolation
- **Observable behavior**: An active (or preview-in-preview-window) plugin contributing a `module` to `app.hold` mounts once in `Shell`, injects zero visual boxes, keeps `module.css` linked across route navigation, hot-swaps effects/CSS on re-install, and unlinks CSS + auto-disables after 3 crashes.
- **Files touched**:
  - `apps/agent-harness-app/src/slots/Slots.ts` (`SlotContexts[UiSlot.AppHold]`)
  - `apps/agent-harness-app/src/slots/Manifest.tsx` (`buildModule` branch for `UiSlot.AppHold` passing `headless: true`)
  - `apps/agent-harness-app/src/modules/ModuleEntry.tsx` (`headless` mode: no loading spinner box, no wrapper `<div>`, `api.chrome` live getters)
  - `apps/agent-harness-app/src/slots/HoldHost.tsx` (new: zero-box `<div data-slot="app-holds" hidden>`, per-entry `HoldBoundary` resetting on `view.hash`, wired to `recordCrash`)
  - `apps/agent-harness-app/src/layout/Shell.tsx` (mounts `<HoldHost route={match?.route.id ?? null} />` in `ShellFrame` `before`)
- **Tests & verification gates**:
  - `tests/app/HoldHost.test.tsx`: table-driven tests proving (1) zero layout box, (2) survival across route transitions `/chats` → `/projects` → `/settings`, (3) `<link data-ui-plugin>` attached on mount, swapped on `hash` change, removed on disable, (4) effect cleanup (`anim.cancel()`) called on swap/disable, (5) synchronous throw and async `Attribution` error hit 3-strike auto-disable without blanking `Shell`.

#### Slice `m3` — Component Token `BuiltIn` wrapper props & `ReplaceableTokenSlot`
- **Observable behavior**: Module factories `defineUiModule<Props>((api) => (props) => ...)` in replaceable slots receive `{ ...slotModel, BuiltIn }`; existing zero-arg Contract 5–9 modules continue working unchanged; throwing or empty replacements fall back cleanly to `BuiltIn`.
- **Files touched**:
  - `packages/ui-sdk/src/index.ts` (`UiModuleFactory<P>`, `UiChromeApi`, `UiSidebarHeaderProps`, `UiComposerSlotProps`, `UiChatHeaderProps`)
  - `packages/ui-sdk/src/Declarations.ts` & `packages/ui-sdk/src/Members.ts` (updated `sdk.d.ts` generation and TS typecheck hints)
  - `apps/agent-harness-app/src/modules/ModuleEntry.tsx` (`slotProps` forwarding into `createElement(made, slotProps)`, flex/contents wrapper handling)
  - `apps/agent-harness-app/src/slots/ReplaceableTokenSlot.tsx` (new shared token resolver + `BuiltIn` prop binder + crash fallback + `ignoredReplacements` tracking)
  - `apps/agent-harness-app/src/features/surfaces/ComposerSlot.tsx` (adopts `ReplaceableTokenSlot` / passes `BuiltIn` to `chat.composer` modules)
- **Tests & verification gates**:
  - `tests/app/ComponentTokens.test.tsx`: proves (1) a `BuiltIn`-wrapping composer/header module renders and delegates props to `<props.BuiltIn />`, (2) selective prop override `<props.BuiltIn placeholder="..." />` works, (3) legacy zero-prop Contract 6 composer module renders identically, (4) priority ordering picks lowest `priority` and records ignored rivals, (5) render throw falls back to `BuiltIn` and increments crash counter.

#### Slice `m4` — `app.sidebar.header`, `app.sidebar.footer`, and `chat.header` in the desktop shell
- **Observable behavior**: Installed plugins can add inline buttons/badges, add stacked 40px sub-rows, or wrap `<props.BuiltIn />` in `app.sidebar.header` (e.g., the `aurora-header` animation example), add footer rows in `app.sidebar.footer`, or wrap `chat.header`, while preserving `--chrome-height` (40px), `--chrome-control-height` (32px), and Tauri window drag regions.
- **Files touched**:
  - `apps/agent-harness-app/src/slots/Builtins.tsx` (registers `app/sidebar.header` and `app/chat.header`)
  - `apps/agent-harness-app/src/features/sidebar/SidebarFrame.tsx` (`SidebarHeaderSlot` with `BuiltInSidebarHeader`, inline additive controls, stacked 40px additive module rows, `app.sidebar.footer` rows, `dragRegionProps`)
  - `apps/agent-harness-app/src/screens/chat/ChatScreen.tsx` (`ChatHeaderSlot` wrapping `<header data-slot="chat-header">`)
  - `apps/agent-harness-app/src/features/settings/ExtensionsTab.tsx` (displays ignored header token replacements alongside ignored pane replacements)
  - `packages/ui-sdk/templates/sidebar-header/` (new starter template for `agha ui plugins new --template sidebar-header` & `ui_plugin_write` `op: "scaffold"`)
- **Tests & verification gates**:
  - `tests/app/SidebarHeaderSlot.test.tsx`: tests `aurora-header` wrapping `<BuiltIn />` (session search filtering + `SortButton` toggle continue working inside the animated wrapper), inline `button`/`badge` contributions, `data-tauri-drag-region` attributes in `WindowFrameKind.Custom` vs `Native`, and `--chrome-height` / `--chrome-control-height` class contracts.
  - `docs/UI_PLUGINS.md` & `docs/APP.md` updated with Contract 10 slots, `BuiltIn` wrapper tokens, and landmarks.

---

### Track B Slices — Unified Full-Stack Plugins & Installed-App Self-Compilation (`u1` to `u5`)

#### Slice `u1` — Packaged `ui-sdk`, offline TypeScript checker, and `AGENT_HARNESS_BUN` in managed desktop & sidecar
- **Observable behavior**: An installed managed desktop app (with `command.env_clear()` and zero git checkout) scaffolds, compiles (`.tsx` + `.css`), typechecks offline (no `bun x`), validates, and installs a code UI plugin end to end.
- **Files touched**:
  - `packages/ui-sdk/src/Template.ts` (explicit `resolveUiSdkDir`, removing implicit `import.meta.dir` reliance when bundled)
  - `packages/ui-sdk/src/BuildCli.ts` (in-process TypeScript `ts.createProgram` checker against packaged `types/` instead of `bun x tsc`; accepts `--out-js` / `--out-css` names)
  - `packages/plugin-ui/src/BunRuntime.ts` (new: `resolveBunExecutable` checking `AGENT_HARNESS_BUN` → `options.bunPath` → `process.execPath` / `BUN_BE_BUN=1` → `PATH` / `BUN_INSTALL` / `.bun` / `%APPDATA%/npm` in direct + `node_modules/bun/bin` layouts)
  - `packages/plugin-ui/src/Tools.ts` & `packages/plugin-ui/src/Check.ts` (uses `resolveBunExecutable`, allow-listed child env, `windowsHide: true`, logs build errors to `<data>/ui-plugins/.build.log`)
  - `scripts/PackageUiSdk.ts` (new: stages `ui-sdk/` templates, SDK sources, React/DOM/ES2022 `.d.ts` files, and bundled TS checker)
  - `apps/agent-harness-app/scripts/PrepareManagedDesktop.ts` (stages `<stage>/ui-sdk/` via `ManagedPreparationCache` and includes `uiSdkFiles` in the `version` sha256 without inflating `engine.assets` past 32)
  - `apps/agent-harness-app/scripts/PrepareSidecar.ts` & `apps/agent-harness-app/src-tauri/tauri.conf.json` (stages `resources/ui-sdk/`)
  - `apps/agent-harness-api/src/DesktopProfile.ts` (wires `ui-tools` options `directory`, `sdkDir`, `bunPath` and sets `AGENT_HARNESS_UI_PLUGINS_DIR` / `AGENT_HARNESS_UI_SDK_DIR` defaults when cleared by `ManagedDesktopOuter.rs`)
- **Tests & verification gates**:
  - `tests/plugins/BunRuntime.test.ts`: table-driven tests for `AGENT_HARNESS_BUN`, bundled `runtime/bun.exe`, npm global `node_modules/bun/bin/bun.exe`, `.cmd` shim rejection, and `BUN_BE_BUN=1`.
  - `scripts/BundledUiBuildProof.ts` (following `scripts/BundledGrepProof.ts` per `bundle-safety`): builds the script bundle + `runtime/bun.exe` + `ui-sdk/` into a temp folder outside the repo, starts the engine with a scrubbed environment (`PATH=C:\Windows\System32` only, no repo path, no network), scaffolds a `.tsx`+`.css` module into a temp workspace, runs `validate` + `install`, verifies `module.js` and `module.css` are built and served, and stops by pid.
  - Gate: `bun run test:guards` (verifying zero new `bundleDirLookup` / `spawnWindowsHide` violations).

#### Slice `u2` — Unified `plugin.json` manifest (`ui` + `data` blocks) and `PluginRelease.ts` dual-target bundler
- **Observable behavior**: `loadPluginManifest` parses `plugin.json` with optional `ui` and `data` blocks; `scripts/PluginRelease.ts` and `Check.ts` build both `src/server.ts` → `index.js` (Bun target) and `src/web.tsx` → `web.js` + `web.css` (browser host-shim target), forbidding cross-environment imports and sealing per-asset `sha256` digests.
- **Files touched**:
  - `packages/kernel/src/Manifest.ts` (`PluginUiFacet`, `PluginDataFacet`, `parsePluginManifest`, `checkManifestAgainstCode` enforcing `"contribute_ui"` when `entry` + `ui` coexist)
  - `packages/ui-sdk/src/Build.ts` (configurable `outJsName` / `outCssName` defaulting to `module.js` / `module.css`, supporting `web.js` / `web.css`)
  - `scripts/PluginRelease.ts` (dual-target build when `manifest.ui` is present, asset sha256 table, `--dry-run` support)
  - `packages/plugin-ui/src/Store.ts` & `packages/plugin-ui/src/Check.ts` (reads either `ui.plugin.json` or `plugin.json` with `ui`)
- **Tests & verification gates**:
  - `tests/kernel/ManifestFullstack.test.ts`: table-driven tests for server-only, UI-only, full-stack, missing `contribute_ui` mismatch, bad entry prefix, and cross-surface import refusal (`@agent-harness/ui-sdk` in `server.ts`, `@agent-harness/kernel` in `web.tsx`).
  - `tests/scripts/PluginReleaseFullstack.test.ts`: verifies `PluginRelease.ts` emits `plugin.json`, `index.js`, `web.js`, `web.css` with reproducible hashes.

#### Slice `u3` — `FullstackPluginState` reducer, atomic Cordis + `agh-ui` mount, and unified trust/grant approval
- **Observable behavior**: Installing, enabling, previewing, crashing (3-strike UI degradation), disabling, or uninstalling a full-stack plugin drives `reduceFullstackPlugin` atomically across Cordis (`kernel.mount`/`unmount` + `PluginGrants`) and `agh-ui` (`<data>/ui-plugins/<id>/` + `ctx.ui`), including community GitHub releases (`EngineInstaller` multi-asset verification) and Settings > Extensions unified cards.
- **Files touched**:
  - `packages/host/src/FullstackPluginState.ts` (new: `FullstackPluginPhase`, `FullstackPluginEvent`, `reduceFullstackPlugin` transition table, derived UI flags/actions)
  - `packages/host/src/FullstackPlugins.ts` (new: coordinates `PluginGrants`, Cordis row mount/unmount, `ctx.ui` registration on the plugin's fiber, `<data>/ui-plugins/<id>/` asset staging, and `degraded_ui_crashed` UI-only detach + `RetryUi`)
  - `packages/plugin-marketplace/src/Engine.ts` & `packages/host/src/methods/Community.ts` (multi-asset release fetch & combined hash verification for `index.js` + `web.js` + `web.css`; stages UI assets on enable/update and cleans on uninstall)
  - `packages/host/src/BuiltInHooks.ts` (`uiInstallDecision` summarizes both backend `capabilities` and frontend `ui.entries` when `plugin.json` is installed by an agent)
  - `apps/agent-harness-app/src/features/settings/PluginManager.ts` & `CommunityPluginsPane.tsx` (renders unified full-stack card showing capabilities, `ctx.data` collections, UI slots, and **Retry UI** when `degraded_ui_crashed`)
- **Tests & verification gates**:
  - `tests/host/FullstackPluginState.test.ts`: exhaustive transition table test covering every row of §4.5 (including `BackendApplyFailed` rollback, `UiCrashLimitReached` keeping backend alive, `RetryUi`, `CapabilityRevoked`, and stale crash events).
  - `tests/api/FullstackPlugins.test.ts`: integration test mounting a full-stack plugin, verifying `plugins.list` + `ui.contributions.list` share owner `<id>`, simulating `server.ts` throw (asserting zero `ui.contributions.list` entries leak), and disabling once (asserting both tool and UI entry vanish together).

#### Slice `u4` — Seamless `server.ts` ↔ `web.tsx` data & events bridge (`ctx.data` auto-allow, `api.data`, `api.events`)
- **Observable behavior**: `server.ts` declares a `ctx.data` collection (`api: "read_write"`) and publishes `ctx.pluginEvents`; `web.tsx` reads/writes records via `api.data.collection<T>("...")` and receives live updates via `api.events.subscribe(...)` with zero edits to `config/plugins.desktop.yaml`, strictly gated by `data:<collection>`, `contribute_ui`, and `requires.scope`.
- **Files touched**:
  - `packages/plugin-data/src/DataService.ts` (capability-backed `apiLevel` check for plugins holding effective `data:<collection>` + `contribute_ui`, plus optional `apiDeny`)
  - `packages/ui-sdk/src/index.ts` (`UiPluginDataApi`, `UiPluginCollection<T>`, `UiPluginEventsApi`)
  - `apps/agent-harness-app/src/modules/PluginDataApi.ts` (new: binds `pluginCollection` onto `ScopedClient` for `plugin` id and multiplexes `plugin.<id>.*` bus wakes onto `api.events.subscribe`)
  - `apps/agent-harness-app/src/modules/ModuleEntry.tsx` (exposes `api.data` and `api.events` on `apiFor`)
- **Tests & verification gates**:
  - `tests/plugins/PluginDataAutoApi.test.ts`: proves a full-stack plugin with granted `data:timers` + `contribute_ui` serves `plugin_data.*` at its declared `manifest.api` level, refuses access if `data:timers` grant is revoked, and respects `mayUse` tenant/project/user scope isolation.
  - `tests/app/FullstackBridge.test.tsx`: end-to-end in-process test where `server.ts` writes a record in a tool call and `web.tsx` rendered in `app.sidebar.header` receives the `api.events` wake and renders the updated row via `api.data.collection("timers").list()`.

#### Slice `u5` — Unified CLI (`agha plugins new/check/apply/watch`) & Authoring Tools (`fullstack` template)
- **Observable behavior**: Developers and agents can scaffold, offline-check, hot-apply, and watch a single full-stack plugin folder (`agha plugins new ./pomodoro --template fullstack`, `agha plugins check`, `agha plugins apply`, `agha plugins watch`, and `ui_plugin_write` `op: "scaffold"` `template: "fullstack"`), updating documentation across `docs/PLUGINS.md`, `docs/UI_PLUGINS.md`, and `docs/CLI.md`.
- **Files touched**:
  - `packages/ui-sdk/templates/fullstack/` (`plugin.json`, `package.json`, `src/server.ts`, `src/web.tsx`, `src/style.css`)
  - `packages/plugin-ui/src/Scaffold.ts` & `packages/plugin-ui/src/Tools.ts` (`template: "fullstack"`, generated `sdk.d.ts` + `CONTRACT.md` covering both `definePlugin` and `defineUiModule`)
  - `apps/agent-harness-cli/src/commands/Plugins.ts` (`agha plugins new`, `check`, `apply`, `watch`, delegating UI-only or full-stack folders through the unified builder/installer)
  - `docs/PLUGINS.md`, `docs/UI_PLUGINS.md`, `docs/CLI.md`, `docs/BUNDLE_CONTRACT.md`
- **Tests & verification gates**:
  - `tests/cli/FullstackPlugins.test.ts`: scaffolds `fullstack` template, runs `agha plugins check` offline, applies to a `--local` host, invokes the plugin's backend tool and verifies its UI contribution + `agh-ui` bundle hash, edits `src/web.tsx` + `src/server.ts`, re-applies, and verifies hot reload + integrity resealing.
  - Final verification: `bun run test:guards`, `bun run docs:check`, and `bun run golden`.

---

## 6. Dependency Graph & Rollout Order

```text
Track A (Shell Malleability)              Track B (Full-Stack & Bundled SDK)
────────────────────────────              ──────────────────────────────────
m1 (Contract 10 wire + landmarks + docs)  u1 (Packaged ui-sdk + offline tsc + AGENT_HARNESS_BUN)
 ├──► m2 (app.hold + CSS + 3-strike)       └──► u2 (Unified plugin.json + PluginRelease dual build)
 └──► m3 (BuiltIn token props + helper)          └──► u3 (FullstackPluginState + atomic Cordis/agh-ui)
       └──► m4 (app.sidebar.header/footer               └──► u4 (ctx.data auto-api + api.data/events)
                + chat.header + aurora proof)                 └──► u5 (fullstack scaffold + CLI + docs)
```

- **Parallelizable**: `m1`–`m4` (Track A) and `u1`–`u3` (Track B) touch disjoint primary files and can be developed in parallel worktrees, joining cleanly at `u4`/`u5` where the `fullstack` starter template demonstrates a Cordis `ctx.data` backend driving an `app.sidebar.header` `BuiltIn`-wrapped UI module.
- **Evidence gate compliance (`AGENTS.md`)**: None of `m1`–`m4` or `u1`–`u5` alters `config/system_prompt.md`, agent prompt files, or guarded tool descriptions in `tests/guards/evidence-gate.json` (`ui_plugin_read` `op: "docs"` serves dynamic contract text at runtime, not in the static tool description).

## 7. Open Questions & Recorded Defaults

1. **Can a plugin hide `app/sidebar.header` or `app/chat.header` with `hidden: true`?**
   - **Default**: **No** (`UiEntry` validator refuses `hidden: true` on header tokens; a replacement module must render UI and if it returns empty `null`, `ReplaceableTokenSlot` falls back to `BuiltIn`). That keeps session search and session switching reachable even if a manifest author misuses `hidden`.
2. **When `web.tsx` hits the 3-strike crash limit in a full-stack plugin, does `server.ts` stay mounted?**
   - **Default**: **Yes (`degraded_ui_crashed`)**, so an active agent turn using a tool or hook from `server.ts` is not killed mid-turn by a React render bug. Settings > Extensions surfaces a clear degraded badge with **Retry UI** and **Disable plugin** (which unmounts `server.ts` too).
3. **Should `ctx.data` auto-open collections to REST/WS for *headless* community plugins without `contribute_ui`?**
   - **Default**: **No** — automatic API exposure (`api: "read" | "read_write"`) requires *both* `data:<collection>` and `contribute_ui` grants (or an explicit operator `apiAllow` entry), minimizing public REST surface when a backend-only tool plugin declares internal storage.
