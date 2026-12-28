---
name: agha-edit-ui
description: Edits the desktop app UI source (screens, Settings tabs, components, theme) with the app's conventions and tests.
when_to_use: The person asks to change, add or restyle a screen, a Settings tab, the sidebar, the chat, a dialog or the theme in the desktop app. A plugin panel or button without app code is `agha-ui-plugin`.
loading: on_demand
---
Context: app source is `apps/agent-harness-app` (React, Vite, Tauri). Read the needed section of `docs/APP.md` before you edit.

## Route

| Goal | Route |
|---|---|
| New page | `src/screens/<name>/` and one line in `src/routes.tsx` |
| Change a screen | its folder, and `src/features/<name>/` |
| Tab or button without app code | use `agha-ui-plugin` |
| New generic component | `bunx shadcn@latest add <name> -y` in the app folder |

## Rules

- Components: `src/components/ui` (shadcn on Base UI) and Tailwind. No other CSS. Do not edit generated files in `components/ui/`. Base UI uses `render={...}`, not `asChild`.
- Backend: `useClient()` and TanStack Query. Add keys to `keys` in `src/client/Query.ts`. Invalidate by prefix.
- Native things go through `src/native/Native.ts`. Never import Tauri in a screen.
- Untrusted text: `Markdown` or plain text. Never HTML.
- Errors: `notifyError` (`src/lib/Toast.ts`) or an inline alert. Wire strings: `src/lib/Wire.ts`.
- Settings collections: `features/settings/CollectionToolbar.tsx` and `Collection.ts`.
- Share code through `features/`, not another screen's components.
- `@/` is `src/`. Keep `tsconfig.json`, `vite.config.ts` and `components.json` in agreement.

## Add a screen

1. Create `src/screens/<name>/<Name>Screen.tsx`, `paths.ts`, `route.tsx` (`RouteDef`: `id`, `path`, `title`, optional `nav`).
2. Register it in `src/routes.tsx`, alphabetically.
3. Pick a free `nav.order` (settings 20, approvals 30, attachments 40, search 50, memory 55, models 60).
4. If the demo world lacks a call the screen makes, add it to `src/demo/Backend.ts`.

## Check

From the repository root, run long commands in the background with a log:

- `bun run app:dev`, then `http://localhost:1420/?demo`.
- `bun run app:test`, `bun run typecheck`, `bun run app:build`, `bun run test:guards`.
- Test logic as plain tests. Test a screen on the demo world (`tests/app/Ui.test.tsx`). Add a new screen to `AxeUi.tsx`. One behaviour per test.
- Update `docs/APP.md`. Run `bun run docs:check`.
- Do not claim a desktop build passed. The Rust shell is not compiled by these checks.
