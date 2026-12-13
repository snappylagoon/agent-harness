---
name: agha-edit-ui
description: Explains how to edit the agent-harness desktop app UI, by adding a screen or Settings tab, using shadcn components and Tailwind, contributing through slots, and testing it.
when_to_use: The person asks to change, add or restyle a screen, a Settings tab, the sidebar, the chat, a dialog or the theme in the desktop app. A plugin panel or button without touching the app code is `agha-ui-plugin`.
loading: on_demand
---
# Editing the agent-harness UI

App: `apps/agent-harness-app` (React, Vite, Tauri shell). Full reference: `docs/APP.md` ("Layout of the source", "Adding a screen", "Slots", "The UI"). Read the section you need before editing.

## Pick the route

| Goal | Route |
|---|---|
| A new page | A folder under `src/screens/<name>/` and one line in `src/routes.tsx` |
| A change to an existing screen | Its folder under `src/screens/` and the shared code in `src/features/<name>/` |
| A tab, button, panel or note added without touching the app code | Not this skill: use `agha-ui-plugin` (a manifest, installed live) |
| A new generic component | `bunx shadcn@latest add <name> -y` from the app folder |

## Rules

- **Components:** build from `src/components/ui` (shadcn on Base UI) and Tailwind utilities. No other CSS: `src/index.css` holds only theme tokens. Do not hand-edit generated files in `components/ui/`. Base UI uses `render={...}`, not `asChild`.
- **Backend:** `useClient()` plus TanStack Query. Add query keys to `keys` in `src/client/Query.ts`, never inline arrays. Invalidate by prefix.
- **Native things** (notify, open a link, pick files) go through `src/native/Native.ts`. Never import Tauri or read the URL or token in a screen.
- **Untrusted text** (model output, tool results, names): render through `Markdown` or as plain text, never as HTML.
- **Errors:** `notifyError` from `src/lib/Toast.ts` for a dismissible failure; an inline alert for what the person must fix in place. Wire strings come from `src/lib/Wire.ts`.
- **Settings collections** (Skills, MCP servers): use `features/settings/CollectionToolbar.tsx` and `Collection.ts`: search, list or grid, and an Add button that opens a modal dialog.
- **Share through `features/`**, not by importing another screen's components. A screen may import another's `paths.ts` to link to it.
- **Imports:** `@/` is `src/`. Defined in `tsconfig.json`, `vite.config.ts` and `components.json`; keep the three in agreement.

## Add a screen

1. Create `src/screens/<name>/<Name>Screen.tsx`, `paths.ts` and `route.tsx` (a lazy element and a `RouteDef` with `id`, `path`, `title`, and optionally `nav: { label, icon, order }`).
2. Register it in `src/routes.tsx`: one import and one array line, alphabetical.
3. Give `nav.order` a free gap (settings 20, approvals 30, attachments 40, search 50, memory 55, models 60).
4. If the demo world does not script a call the screen makes, add it to `src/demo/Backend.ts`.

## Add a Settings tab

Built-in tabs live in `screens/settings/` and `features/settings/` (pure logic in `Skills.ts` and `Mcp.ts`). An operator-only tab is left out, not shown as an error, when the token is refused (`isRefusal`).

## Run and check

Run from the repository root:

- `bun run app:dev`, then open `http://localhost:1420/?demo` for the demo world, or `/?api=URL&token=T` for a server.
- `bun run app:test` (tests in `tests/app`), `bun run typecheck`, `bun run app:build`, `bun run test:guards`.
- Tests: logic as plain tests; a screen in the DOM on the demo world (`tests/app/Ui.test.tsx`: `open(hash)`, `fireEvent`, `waitFor`, `findBy...`). Add a new screen to the list in `AxeUi.tsx`. One behaviour per test (see AGENTS.md).
- Run long commands in the background with a log, as AGENTS.md says.
- Update `docs/APP.md` in the same change, then run `bun run docs:check`.
- The docs' record did not compile the Rust shell: say so, never claim a desktop build passed.
