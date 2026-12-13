Status: proposed, 2026-12-10. Nothing built. Written from a read-only survey of `apps/agent-harness-app` (`src/`, `public/`, `src-tauri/`), `tests/app`, `tests/guards` and the protocol catalogue. Answer to the owner's question: no, there is no app-wide app-state service or local-storage service; there are eleven hand-written copies of the same try/catch-around-`localStorage` code, and none of them is shared.

# App state and local store: one place for the app's key/value memory

## 1. The question

The owner asked for two services (named `app-state.service.ts` and `local-storage.service.ts` in the Angular habit; here files are PascalCase, so the concept matters, not the name):

- **appState**: short-lived memory, lives until the window closes.
- **local storage**: information the app must keep across restarts.

Does the app have them? **No.** There is no module that owns either idea. Each feature that needed to remember something wrote its own read, write, default and `try/catch` against `window.localStorage` or `globalThis.localStorage`, and each feature that needed window-wide shared state wrote its own `let` plus a `Set` of listeners plus `useSyncExternalStore`. The closest things to a pattern are `features/sidebar/CurrentProject.ts` (the best copy: it takes an injectable store for tests and tells every component in the window) and `features/settings/Flags.ts`, but even those two differ from each other.

There is no `sessionStorage` use anywhere, and no host-side key/value store the app could use instead (section 3.5).

## 2. What exists today

Scope: `apps/agent-harness-app/src`, `public/`, `src-tauri/`. `grep` for `localStorage`, `sessionStorage`, `document.cookie`, `useSyncExternalStore` and the `agent-harness` key strings. The Tauri shell (`src-tauri/src/lib.rs`) keeps no state of its own (it creates the app data directory for the sidecar only); the other app packages (`agent-harness-api`, `-cli`, `-client-sdk`) have no browser storage.

### 2.1 Persisted today (all in `localStorage`)

"Lifetime wanted" is the lifetime the code's own comments or behaviour ask for. Test coverage names the file in `tests/app` that exercises the read or write; "none" means no test found by name.

| Key | File (read, write lines) | What it holds | Lifetime wanted | Read and written how | try/catch | Test coverage |
|---|---|---|---|---|---|---|
| `agent-harness-theme` | `features/theme/Theme.ts` (15, 24); duplicated in `public/theme-init.js` (6) | `light`, `dark` or `system` | persisted | Raw string; `readTheme`, `saveTheme`, `ThemeProvider.tsx` keeps it in `useState` | yes, both copies | `Foundation.test.ts` (also keeps `theme-init.js` equal to `Theme.ts`) |
| `agent-harness-sidebar-width` | `components/ui/lib/sidebar-width.ts` (30, 40, 42) | Sidebar width in px; removed when it is the default | persisted | Raw integer string, regex-validated and clamped; `sidebar.tsx` reads it once into `useState` (82) | yes | `SidebarWidth.test.ts` (pure part only) |
| `agent-harness-sidebar-split` | `components/ui/lib/split-size.ts` (45, 59, 61) | Chats pane share of the sidebar, 0..1 | persisted | Raw float string, regex-validated; `SidebarFrame.tsx` reads into `useState` (40), commits at 114 | yes | `SplitSize.test.ts` (pure part only) |
| `agent-harness-model-favorites` | `features/chat/Models.ts` (170, 179) | Starred model addresses | persisted | JSON array of strings, filtered; `ModelPicker.tsx` 156 and 176 | yes | `ModelSelectorLogic.test.ts` |
| `agent-harness-model-filter` and `agent-harness-model-filter:<storageKey>` | `features/chat/Models.ts` (195, 203) | Last filter chip per picker (composer, `models.field`, others) | persisted (mild) | Raw string; `ModelPicker.tsx` 157 and 180 | yes | `ModelSelectorLogic.test.ts` |
| `agent-harness.permission-mode` | `features/chat/PermissionMode.ts` (80, 89) | Last permission choice (`ask`, `accept_edits`, `approve_for_me`, `full`) | persisted | Raw string, checked against `KNOWN`; injectable `store` argument; readers `PermissionSelector.tsx` 35 and 51, `FoldersTab.tsx` 56, `useCreateSession.ts` 29 | yes | `PermissionMode.test.ts` |
| `agent-harness-app.collection.<key>` | `features/settings/Collection.ts` (44, `readView`, `writeView`) | `list` or `grid` per settings collection | persisted | Raw string; `CollectionToolbar.tsx` 17 and 22; injectable store | yes | `Collection.test.ts` |
| `agent-harness-app.flags` | `features/settings/Flags.ts` (18, 36) | Options of the app itself (`traceLinks`) | persisted | JSON object of booleans; module cache plus listeners plus `useSyncExternalStore`; readers `ChatScreen.tsx` 64, `SettingsScreen.tsx` 179 to 182 | yes | `Foundation.test.ts` (resetFlags) |
| `agent-harness-app.sidebar.project` | `features/sidebar/CurrentProject.ts` (16, 26) | Selected project id, or none | persisted | Raw string, empty means none; module cache plus listeners plus `useSyncExternalStore`; injectable store | yes | `CurrentProject.test.ts` |
| `agent-harness-app.sidebar.segment` | `features/sidebar/CurrentProject.ts` (84, 93) | `chats` or `projects` | persisted | Raw string; second copy of the cache pattern in the same file | yes | `CurrentProject.test.ts` |
| `agent-harness-app.chat.board` | `screens/chat/ChatBoard.tsx` (19, 26) | Task panel `open` or `closed` | **short memory**: the file's own comment says "kept per window" | Raw string in `localStorage`; `useState(loadOpen)` | yes | `BoardUi.tsx` (indirect) |
| cookie `sidebar_state` | `components/ui/sidebar.tsx` (103) | shadcn's sidebar open flag, 7 days | none: nothing reads it back | `document.cookie` write | no | none |

That is 11 key families in 10 files plus the `theme-init.js` classic script and one write-only cookie.

### 2.2 Short-lived state held in modules (no storage)

| Store | File | What it holds | How |
|---|---|---|---|
| Inspect dialog | `features/inspect/Inspect.ts` (14, 41) | What is being inspected, and where Back goes | `let state` plus `Set` listeners plus `useSyncExternalStore` |
| Sub-agent menu open | `features/subagents/OpenStore.ts` (7, 35) | Menu open flag, opened by the `open_delegates` command | same hand-rolled pattern |
| Place before own sidebar | `router/Router.tsx` (85) | Path to return to from the settings | bare `let placeBefore`, no hook |
| Composer draft | `features/chat/Composer.tsx` (100) | The text typed in the box | component `useState`: lost when the route changes (see open question 5) |

Not state of this plan: `slots/Slots.ts` and `screens/panels/PanelScreen.tsx` use `useSyncExternalStore` over a registry (plugin contributions), and `router/Router.tsx` over `location.hash`. They subscribe to something that is not a value the app owns.

### 2.3 Call-site count

- Direct `localStorage` call sites (each `getItem`, `setItem`, `removeItem` line): 23 lines in 9 TypeScript files, plus 1 in `public/theme-init.js`.
- Hand-written try/catch wrappers: 19 (a read and a write for most keys).
- Hand-written `useSyncExternalStore` plus listener sets that hold app state: 5 (`CurrentProject.ts` twice, `Flags.ts`, `Inspect.ts`, `OpenStore.ts`).
- Component-side callers to switch (section 6): 14 files.

## 3. Gaps and risks

1. **Blocked or missing storage.** Reading `window.localStorage` can itself throw (private windows, blocked site data). Every copy handles it, but by repeating the try/catch; `ChatBoard.tsx` and `Models.ts` read `globalThis.localStorage` inside the try, `Collection.ts` has a `browserStore()` helper, and `PermissionMode.ts` documents why. Nothing says what happens next: the "not kept" branch silently loses the value, with no memory fallback, so a blocked store makes `CurrentProject` forget on the next read when the cache is reset.
2. **Test and server environments.** There is no `localStorage` in `bun test` without a DOM. Three modules grew an injectable `store` argument (`CurrentProject`, `PermissionMode`, `Collection`) and the others cannot be tested at all outside the DOM tests. Each test of a cached module needs its own `reset*` function (`resetCurrentProject`, `resetSidebarSegment`, `resetFlags`).
3. **No change events.** The `storage` event, which tells a second window of the same origin that a key changed, is never listened to. In-window sync exists only where a module wrote its own listener set (`CurrentProject`, `Flags`); the theme, favourites, width and chip are read once into `useState` and never refresh. A second window, or a dev reload on the same port, shows stale values.
4. **Duplicated try/catch code.** 19 wrappers with five different shapes: raw string, number by regex, JSON array, JSON object, and an enum check. Most of them re-implement "empty or invalid means the default".
5. **Key-name drift.** Three prefixes for one app: `agent-harness-app.` (7), `agent-harness-` (5), `agent-harness.` (1), plus separators `.`, `-` and `:`. Keys are string constants in the file that uses them, so there is no list of what the app stores, no collision check, and a second page cannot discover a key. `ModelPicker.tsx` documents that favourites deliberately have no per-picker key; that is invisible from anywhere else.
6. **No schema, version or migration.** Each reader validates its own shape, which is good, but nothing records a version. A change of shape (for example the permission choices) can only be handled by a reader that tolerates both, and a key rename strands the old value forever.
7. **Lifetime confusion.** `ChatBoard.tsx` says "kept per window" and persists forever. `CurrentProject.ts` comments say "it holds until the window closes when the storage cannot keep it", which describes the failure mode as if it were a feature. `Inspect.ts` and `OpenStore.ts` are short memory but share no code with the persisted ones, so promoting a value from one lifetime to the other means rewriting it.
8. **Stale ids.** `agent-harness-app.sidebar.project` stores a host id. A deleted project, another tenant or another host leaves a dangling id; the app copes (it falls back to none) only where the screen checks it. A validator that can see the loaded data does not exist.
9. **Origin scoping.** `localStorage` is per origin. The dev window runs at `http://localhost:1420`, and `AGENT_HARNESS_DEV_PORT` (`DevPort.ts`) moves it: a run on another port has an empty store. This is a feature for isolated runs and a surprise for everyone else; the plan documents it rather than fixes it.
10. **Dead code.** The `sidebar_state` cookie (shadcn default) is written and never read; the app already persists the width itself.
11. **Guards.** Nothing stops the next feature from calling `localStorage` again. The ratchet guards (`tests/guards`) cover wire strings and step texts, not storage.
12. **Secrets.** None of the 11 keys holds a secret today. Nothing prevents the 12th from doing so.

### 3.5 Is there a host or engine store the app could use instead?

Searched `packages/protocol`, `docs/PROTOCOL.md`, `docs/CONFIGURATION.md` and the method catalogue for a user-settings, preferences or key/value method. There is none. The host has `config.*` (tenant configuration), `sessions.settings.*` and `session_types.settings.*` (versioned settings of a session or a type), `agents.*`, and `ui.contributions.list` (plugin slots). These are engine configuration that changes agent behaviour, are versioned, and are guarded by scopes (`config:admin`).

So for the pure UI memory in section 2 (sizes, view mode, open panels, chip, theme) the browser store is the right home: it is per device, needs no round trip, and must work before the host is up (the theme is applied before first paint). The host is the better home in these cases, and only then:

- the value changes what the agent does (the default permission mode that seeds a new session's `permission_mode`, `useCreateSession.ts` 29): that is a setting of the session type, which already has a versioned home;
- the value must follow the person to another device, to the CLI, or into the factory features (a default project, favourite models), which needs a new per-user preference method; that is a protocol change and is out of scope here (open question 2);
- the value is shared by several people (a team default).

## 4. Proposed design

Two small typed modules and one registry, under `apps/agent-harness-app/src/lib/`. No new dependency.

### 4.1 Files

| File | Holds |
|---|---|
| `lib/StoreKeys.ts` | The registry: one typed entry per key, in two tables, `LocalKeys` and `AppKeys`. The only place a key string is written. |
| `lib/LocalStore.ts` | The persisted store (`localStorage` behind a backend) and `useLocalValue`. |
| `lib/AppState.ts` | The short-lived store (a `Map` in memory, optionally mirrored in `sessionStorage`) and `useAppValue`. |
| `lib/KeyValue.ts` | The shared core both use: the backend interface, the `defineKey` helper, the cache, the listener sets, the `useSyncExternalStore` glue. |
| `tests/app/LocalStore.test.ts`, `tests/app/AppState.test.ts` | The tests of the above, with the in-memory backend. |

Splitting `KeyValue.ts` out keeps the two public modules about 30 lines each: they differ only in the backend and the lifetime.

### 4.2 A key is a typed definition

```ts
// lib/KeyValue.ts
export interface KeyDef<T> {
  readonly id: string;                         // the one spelling of the key: "agent-harness-app.sidebar.width"
  readonly version: number;                    // bumped when the stored shape changes
  readonly fallback: T;                        // what a missing, invalid or blocked read returns
  readonly parse: (raw: unknown) => T | null;  // the validator: null means "not valid, use the fallback"
  readonly legacy?: readonly { id: string; parse: (raw: string) => T | null }[]; // old keys, migrated once
}
export const defineKey = <T>(def: KeyDef<T>): KeyDef<T> => def;
```

Stored form is JSON of an envelope `{ "v": 1, "d": <value> }`; a read that cannot parse the JSON, finds another `v`, or fails `parse` returns `fallback` and does not overwrite what is stored (a newer app version may still want it). A key whose value equals its fallback is removed rather than stored, as `sidebar-width.ts` and `split-size.ts` do today.

The registry then reads like a table, and `StoreKeys.ts` becomes the list of everything the app remembers:

```ts
export const LocalKeys = {
  theme: defineKey({ id: "agent-harness-app.theme", version: 1, fallback: "system" as ThemeChoice, parse: asThemeChoice, legacy: [{ id: "agent-harness-theme", parse: asThemeChoice }] }),
  sidebarWidth: defineKey({ ... }),
  modelFavorites: defineKey({ ... }),
  // ...
} as const;
export const AppKeys = { boardOpen: defineKey({ ... fallback: false }), inspected: ..., subAgentMenuOpen: ... } as const;
```

Keys with a parameter (`collection.<key>`, `model-filter:<storageKey>`) are functions that return a `KeyDef`, so the id is still built in one file.

### 4.3 The store API

```ts
export interface KeyValueStore {
  get<T>(key: KeyDef<T>): T;
  set<T>(key: KeyDef<T>, value: T): void;       // writes memory first, then the backend; a failing backend is not an error
  remove<T>(key: KeyDef<T>): void;
  subscribe<T>(key: KeyDef<T>, listener: () => void): () => void;
  readonly persistent: boolean;                  // false when the backend threw: the value lives in memory only
}
export const localStore: KeyValueStore;          // backend: window.localStorage
export const appState: KeyValueStore;            // backend: sessionStorage, else memory
export const createStore: (backend: Backend) => KeyValueStore;  // tests and Storybook-like uses
```

Rules the core enforces, once:

- **Memory first.** `set` updates the in-memory cache, notifies the key's listeners, then tries the backend inside the one `try/catch`. A blocked backend loses persistence, not the value: the rest of the window still agrees. This replaces the "not kept" comments.
- **Lazy backend.** The backend is looked up on first use inside the `try`, never at import time (a blocked store throws on lookup).
- **Stable snapshots.** `get` returns the cached object until the value changes (a requirement of `useSyncExternalStore`, which `Flags.ts` gets right and a naive `JSON.parse` per call would break).
- **Cross-window sync.** `LocalStore` listens once to the window's `storage` event, drops the cached value of the changed key, and notifies. `AppState` does not listen: a window's short memory is its own.
- **Server snapshot.** The third argument of `useSyncExternalStore` returns the fallback; no DOM access at import, so modules load in `bun test`.

### 4.4 React hooks

```ts
export const useLocalValue = <T,>(key: KeyDef<T>): readonly [T, (next: T) => void, () => void] => ...
export const useAppValue   = <T,>(key: KeyDef<T>): readonly [T, (next: T) => void, () => void] => ...
```

Both are `useSyncExternalStore(subscribe, get, () => key.fallback)` plus stable `set` and `reset` callbacks. The setter takes a value, not an updater function (a typed updater can be added when a caller needs it). `CurrentProject.ts` keeps its derived hook `useSidebarProject` and `SidebarSegment` enum, and calls `useLocalValue(LocalKeys.sidebarProject)` inside.

Non-React code (the pure functions in `sidebar-width.ts`, `Theme.ts`) calls `localStore.get` and `localStore.set` directly.

### 4.5 Test double

`createStore(memoryBackend())` returns an isolated store; `tests/app` swaps the singletons through `setBackendForTests(localStore, backend)` (exported from `KeyValue.ts`) and calls `store.reset()` after each test, so every module's own `reset*` function goes away. The memory backend can also be told to throw on every call, which gives the blocked-storage case one shared test instead of one per feature. The current per-feature tests keep their behaviour assertions and lose their storage plumbing (AGENTS.md: short, focused tests; a table for the cases of one rule).

### 4.6 The theme's first paint

`public/theme-init.js` must run before the bundle and cannot import the store. Keep it as the one classic-script exception: it reads the same key, in the same stored form (`{"v":1,"d":"dark"}`), with the existing test in `Foundation.test.ts` extended to prove the key and the form equal the registry's. It is listed as an allowed home in the guard (4.8).

### 4.7 What must NOT go in either store

- Secrets of any kind: API keys, tokens, the sidecar's host auth token, provider credentials. These live in the host's `secrets` seam (docs/SECRETS.md); the browser store is readable by any script on the origin and by anyone with the profile folder.
- Anything the host or the agent needs to see (it will not see it), or that changes agent behaviour (session settings, section 3.5).
- Session content: turns, attachments, file bodies, search results, model catalogue data. Those are queried, not cached by hand (TanStack Query already caches the reads).
- Large values. `localStorage` is about 5 MB per origin and synchronous; the store refuses a value whose JSON passes a cap (proposed 64 KB) and logs once.
- Personal text typed by the person (drafts) in `LocalStore`: if drafts are kept at all, they go in `AppState` only (open question 5).
- Server-derived ids kept as truth. A stored id (the project) is a hint: the reader checks it against the loaded list.

### 4.8 Ratchet guard

Add to `tests/guards` a rule `directStorage`, in the style of `LiteralGuards.test.ts` and `Ratchet.ts`:

- Pattern: `\b(?:window\.|globalThis\.)?(?:localStorage|sessionStorage)\b` and `document\.cookie` in `apps/agent-harness-app/src/**` and `public/**`, outside the homes `src/lib/KeyValue.ts`, `src/lib/LocalStore.ts`, `src/lib/AppState.ts` and `public/theme-init.js`.
- A second rule `storageKeyLiteral`: a quoted string starting `agent-harness` outside `src/lib/StoreKeys.ts` (and the existing non-storage uses, which the first run will list).
- The first run records the current sites in `tests/guards/ratchet-exceptions.json` (the 10 files of section 2.1); each migration phase lowers the count; the end state is an empty list. This follows the rule in AGENTS.md that the list may only shrink.
- Check `tests/guards/SourceScan.ts` first: if it scans `packages/*/src` only, extend its roots to `apps/agent-harness-app/src`.

## 5. Inventory to migrate

Every call site, in the order of the phases (section 7). "Lines" are in the files as of `d912a8f1`.

| # | File | Lines | What changes | Store | Phase |
|---|---|---|---|---|---|
| 1 | `src/features/theme/Theme.ts` | 8, 15, 24 | `THEME_KEY` goes to the registry; `readTheme` and `saveTheme` call `localStore`; migrates `agent-harness-theme` | local | S1 |
| 2 | `public/theme-init.js` | 6 | reads the new key and form, with the legacy key as a fallback; kept as the one allowed script | local (exception) | S1 |
| 3 | `src/features/theme/ThemeProvider.tsx` | 15, 30 | `useState(readTheme)` becomes `useLocalValue(LocalKeys.theme)` | local | S1 |
| 4 | `src/features/sidebar/CurrentProject.ts` | 8 to 62 (project), 79 to 111 (segment) | both hand-written caches and their listeners go; `useCurrentProject` and `useSidebarSegment` wrap `useLocalValue`; `loadCurrentProject`, `saveCurrentProject`, `loadSegment`, `saveSegment`, `reset*` are removed | local | S1 |
| 5 | `tests/app/CurrentProject.test.ts` | whole file | uses the test backend; no `reset*` | tests | S1 |
| 6 | `src/screens/chat/ChatBoard.tsx` | 15 to 28, 33 | `loadOpen` and `saveOpen` go; `useAppValue(AppKeys.chatBoardOpen)` (it is short memory) | **app** | S1 |
| 7 | `src/features/settings/Collection.ts` | 34 to 62 | `viewStorageKey`, `browserStore`, `readView`, `writeView` go; a keyed registry function `LocalKeys.collectionView(key)` | local | S1 |
| 8 | `src/features/settings/CollectionToolbar.tsx` | 17, 22 | `useLocalValue(LocalKeys.collectionView(key))` | local | S1 |
| 9 | `src/features/settings/Flags.ts` | 12 to 56 | the module cache, `load`, listeners and `resetFlags` go; `useFlag` wraps `useLocalValue(LocalKeys.flags)` and keeps `FLAGS` and `flagValue`; `setFlag` calls `localStore.set` | local | S1 |
| 10 | `src/screens/chat/ChatScreen.tsx`, `src/screens/settings/SettingsScreen.tsx` | 64; 20, 179 to 182 | no change in the call (`useFlag`, `setFlag`) | local | S1 |
| 11 | `src/components/ui/lib/sidebar-width.ts` | 4, 28 to 46 | `readSidebarWidth`, `saveSidebarWidth` call `localStore` (the clamp is the key's `parse`); the pure key and clamp functions stay | local | S2 |
| 12 | `src/components/ui/sidebar.tsx` | 82, 86, 37 to 38, 103 | `useLocalValue(LocalKeys.sidebarWidth)`; delete the `sidebar_state` cookie write and its two constants (nothing reads it) | local | S2, S4 |
| 13 | `src/components/ui/lib/split-size.ts` | 3 to 6, 43 to 64 | same as 11 | local | S2 |
| 14 | `src/features/sidebar/SidebarFrame.tsx` | 7, 40, 114 | `useLocalValue(LocalKeys.sidebarSplit)` | local | S2 |
| 15 | `src/features/chat/Models.ts` | 165 to 205 | `loadFavorites`, `saveFavorites`, `loadChip`, `saveChip`, `FAVORITES_KEY`, `FILTER_KEY`, `chipKey` go; `LocalKeys.modelFavorites` and `LocalKeys.modelFilter(storageKey)` | local | S2 |
| 16 | `src/features/models/ModelPicker.tsx` | 24 (comment), 25, 104, 156, 157, 176, 180 | the two `useState(load...)` become `useLocalValue`; `FIELD_STORAGE_KEY` stays as a picker identity, not a storage key | local | S2 |
| 17 | `src/features/settings/AgentsTab.tsx` | 25, 273 | passes `FIELD_STORAGE_KEY`; no change | local | none |
| 18 | `src/features/chat/PermissionMode.ts` | 70 to 92 | `KEY`, `ChoiceStore`, `loadPermissionChoice`, `savePermissionChoice` go; `LocalKeys.permissionChoice` (the `KNOWN` check is its `parse`). See open question 2 before moving to the host | local | S2 |
| 19 | `src/features/chat/PermissionSelector.tsx` | 35, 51 | `useLocalValue(LocalKeys.permissionChoice)` | local | S2 |
| 20 | `src/features/settings/FoldersTab.tsx` | 56 | `localStore.get(LocalKeys.permissionChoice)` | local | S2 |
| 21 | `src/screens/sessions/useCreateSession.ts` | 29 | same | local | S2 |
| 22 | `src/features/inspect/Inspect.ts` | 11 to 48 | `state` and listeners go; `useAppValue(AppKeys.inspected)`; `inspect`, `closeInspect`, `inspectBack` stay as functions over `appState` | **app** | S3 |
| 23 | `src/features/subagents/OpenStore.ts` | 7 to 40 | same: `AppKeys.subAgentMenuOpen`; `openSubAgentMenu` is called by the `open_delegates` client action, so it stays a plain function | **app** | S3 |
| 24 | `src/router/Router.tsx` | 85 to 100 | `placeBefore` becomes `AppKeys.placeBeforeOwnSidebar` | **app** | S3 |
| 25 | `src/features/chat/Composer.tsx` | 100 | optional: the draft per session in `AppKeys.draft(sessionId)` (open question 5) | **app** | S3, optional |
| 26 | `tests/app/*` (`Foundation`, `ModelSelectorLogic`, `PermissionMode`, `Collection`, `SidebarWidth`, `SplitSize`, `CurrentProject`, `BoardUi`, `ScreensUi`, `SidebarUi`, `SidebarPanesUi`) | where they stub `localStorage` | switch to the test backend; delete per-module reset helpers | tests | with each phase |
| 27 | `tests/guards/LiteralGuards.test.ts` (or a new `StorageGuards.test.ts`), `tests/guards/ratchet-exceptions.json` | new rules | the guard of section 4.8 | guards | S0 |
| 28 | `docs/APP.md` | storage section | what is stored, where, with what lifetime (generated from the registry or checked against it) | docs | S4 |

Counts: 28 rows; the production call sites switch to the stores; 11 key families; 3 short-memory stores move to `appState` plus 1 optional; 1 dead cookie goes.

## 6. Which lifetime each value gets

| Value | Store | Reason |
|---|---|---|
| theme, sidebar width, split, collection view, model favourites, model chip, flags, permission choice, selected project, sidebar segment | `localStore` | the person set it on purpose and wants it next launch |
| chat task panel open | `appState` | the code's comment already says "per window"; it should not persist for every future chat |
| inspect dialog target, sub-agent menu, place before settings | `appState` | transient UI state |
| composer draft | `appState` (optional) | kept while the window lives so a route change does not lose it; never persisted |
| the sidebar cookie | neither | delete |

## 7. Phased migration

Each phase is its own branch, merges on green `bun run typecheck`, `bun test` for `tests/app`, and `bun run test:guards`; one full `bun test` at a time (AGENTS.md).

- **S0, the modules (about 1 day).** `KeyValue.ts`, `LocalStore.ts`, `AppState.ts`, `StoreKeys.ts` (empty tables), the hooks, the memory and throwing backends, the tests (get, set, remove, fallback on invalid, fallback on a throwing backend, memory-first on a blocked backend, snapshot identity, `storage` event, legacy migration, size cap), and the `directStorage` and `storageKeyLiteral` guards with the current sites recorded as exceptions. No behaviour change.
- **S1, the simple keys (about 1 day).** Rows 1 to 10: theme (with `theme-init.js`), the two sidebar caches, chat board, collection view, flags. These are the enum and boolean keys and the three files that already have a cache and listeners, so the hooks replace real code. Lower the ratchet counts.
- **S2, the numbers, lists and the permission choice (about 1 day).** Rows 11 to 21: sidebar width and split (and the cookie), favourites and chip, permission choice.
- **S3, the short memory (half a day).** Rows 22 to 25: `Inspect.ts`, `OpenStore.ts`, `placeBefore`, the optional draft.
- **S4, close (half a day).** Delete the cookie, every `reset*` helper, the exceptions that remain; the ratchet list is empty; `docs/APP.md` gets a "What the app remembers" section; this spec's status line says what was built, and the how-it-works text moves into the docs page (AGENTS.md).

Legacy keys migrate lazily, per key: on a read that finds the new id empty, the store tries each `legacy` entry, writes the new key, removes the old one. Legacy entries stay for two releases, then are deleted from the registry.

## 8. Open questions, with a recommendation each

1. **What backs `appState`: memory only, or `sessionStorage`?** Memory only loses state on a webview reload and on a Vite hot reload of the module in dev. `sessionStorage` survives a reload and dies with the window, which is exactly "until the window closes". It is per tab and is not shared with a second window. *Recommendation:* `sessionStorage` behind the same memory-first, try/catch core, falling back to memory when blocked. The store reports `persistent`.
2. **Should any of the persisted values move to the host?** The permission choice, favourites and the selected project are the candidates: they describe the person, not the window, and the CLI or a second device would want them. The host has no per-user preferences method today. *Recommendation:* build the local store first, mark these three in the registry with `home: "host-later"` (documentation only), and open a separate protocol proposal for `preferences.get` and `preferences.set` only when a second client needs them. Do not put the permission default in the host as a side effect of this plan.
3. **Rename the keys or keep the legacy spellings?** Unifying on `agent-harness-app.<area>.<name>` ends the drift but costs a migration and a theme-init update. *Recommendation:* rename, with the lazy migration of section 7 and the legacy entries kept for two releases; a one-time loss of a size or a star is the worst case if something is missed, and the registry makes the migration testable.
4. **Version in the key or in the envelope?** The envelope `{v, d}` keeps one key per concept and lets a reader refuse a newer version without touching it, but `theme-init.js` must parse it. *Recommendation:* the envelope; `theme-init.js` is 12 lines and has a test that ties it to the registry.
5. **Are drafts kept across route changes?** The composer draft is lost today when the person opens another chat. *Recommendation:* out of scope for the migration; do row 25 as a separate small change after S3, in `appState` only, never in `localStore`.
6. **Namespace per host or tenant?** With more than one host (the history-hosts feature) a stored project id or favourite list can belong to another host. *Recommendation:* add an optional `scope` argument to keyed registry functions, unused now; revisit when the app can be pointed at two hosts in one profile.
7. **Cross-window sync, is it worth it?** The `storage` listener costs about ten lines and one test. *Recommendation:* include it in `LocalStore` (S0); it also makes two dev windows agree.
8. **Cap and refusal on size.** *Recommendation:* 64 KB per key, refuse and log once, no automatic eviction.
