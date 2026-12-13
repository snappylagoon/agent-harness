# Desktop app UI: moving to shadcn/ui and its AI patterns

Status: done (3 Dec 2026). All phases are built: the foundation (0, 1), the chat (2), sessions, approvals and dialogs (3), the data screens (4) and the cleanup (5): `styles.css` and the `legacy` layer are deleted, every screen is lazy, and `docs/APP.md` is rewritten. Verified: `bun test tests/app` (329 tests, 5 runs in a row under bun's 5 s ceiling, none over 1 s), axe-core on every screen in demo mode, `cargo check` with `dragDropEnabled: false`, the build (entry chunk 106 kB, was 1,102 kB), and a screenshot of every screen in light and dark at 1100 and 720 px in headless Edge (it found and fixed the missing navigation at 720 px and a broken approvals card). Open: nothing was run in the Tauri window itself (a real file drop, WebView2 scrollbars), colour contrast was judged by eye (axe cannot measure it in happy-dom), and the first load is still about 650 kB of JavaScript. The foundation is in `apps/agent-harness-app` and described in [APP.md](../APP.md#the-ui). Checked in phase 0: Base UI is a go in the test DOM (Dialog, Command and Sonner run in happy-dom with no polyfill); the pattern pages were read and none needs the `ai` package; Tool and Reasoning are both the Trace component; the build grew by 267 kB of JavaScript (about 300 kB more with Recharts); not looked at in the Tauri window. Goal: replace the app's hand-written markup and CSS (`apps/agent-harness-app`) with shadcn/ui components and the shadcn AI patterns, without changing what the app does or how it talks to the engine (the SDK, the feed reducer and the demo mode stay).

Facts about shadcn come from its own pages, read on 3 Dec 2026: [AI Elements](https://ui.shadcn.com/docs/ai-elements), [the Oct 2026 changelog](https://ui.shadcn.com/docs/changelog/2026-10-ai-elements), [Base UI as the default](https://ui.shadcn.com/docs/changelog/2026-07-base-ui-default), [the Vite install](https://ui.shadcn.com/docs/installation/vite) and [the component list](https://ui.shadcn.com/docs/components). The individual pattern pages and `components.json` were not read: what depends on them is marked **to verify** and is the work of phase 0.

## What the app is today

| Part | Size | What it is |
|---|---|---|
| Markup | 36 `.tsx` files, 2,356 lines | 8 screens (sessions, chat, approvals, attachments + file, search, memory, models, settings, traces), shared `features/`, one `layout/Shell.tsx` |
| Styling | `src/styles.css`, 537 lines, 63 classes | plain CSS with variables, light and dark by `prefers-color-scheme`; no framework, no component kit |
| Raw HTML controls | 33 `button`, 13 `input`, 8 `select`, 3 `textarea`, 4 `table`, 17 `label`, 1 `details` | no `dialog` element: the new-session modal is a `div` (`modal-backdrop`, `role="dialog"`) |
| Markdown | `features/markdown/Markdown.tsx` | `react-markdown`, no raw HTML, link allow-list with a confirm, no images: the security rule of `docs/APP.md` |
| Data and state | TanStack Query, the SDK, `feed/Reducer.ts` and `TurnView.ts` | the chat renders a `TurnView` (reasoning, tool calls, usage, state), not a raw feed |
| Routing | `router/Router.tsx` (about 90 lines, hash router) | one line per screen in `routes.tsx` |
| Tests | 230 app tests, happy-dom and Testing Library | render-and-interact per screen in demo mode, queried by role and text; a sanitiser test with a malicious payload |
| Build | Vite 8, React 19, a 623 kB main chunk | strict CSP in `tauri.conf.json` (`style-src 'self' 'unsafe-inline'`) |

## What shadcn offers (and what it asks for)

- **Base library.** New projects use **Base UI** by default; **Radix** is fully supported and not deprecated; **React Aria** is a third option. Every component ships for each. `asChild` is `render` in Base UI.
- **Setup on Vite.** Tailwind v4 (`@tailwindcss/vite`), an `@/*` path alias in `tsconfig` and `vite.config.ts`, `npx shadcn init`, then `shadcn add <component>`. The code is copied into the project; there is no UI package. No page mentions Tauri; it is a standard Vite and React setup.
- **Base components** (the list the docs show): Accordion, Alert, Alert Dialog, Avatar, Badge, Breadcrumb, Button, Button Group, Calendar, Card, Chart, Checkbox, Code Block, Collapsible, Combobox, Command, Data Table, Dialog, Drawer, Dropdown Menu, Empty, Field, Hover Card, Input, Input Group, Item, Kbd, Label, Menubar, Native Select, Navigation Menu, Pagination, Popover, Progress, Radio Group, Resizable, Scroll Area, Select, Separator, Sheet, Sidebar, Skeleton, Slider, Spinner, Switch, Table, Tabs, Textarea, Toast, Toggle, Toggle Group, Tooltip, Typography; and for chat: Message Scroller, Message, Bubble, Marker, Attachment, Questionnaire, Trace.
- **AI patterns (21, "AI Elements").** Part of shadcn/ui now, copied into the project, built from the components above: Chain of Thought, Chat, Checkpoint, Confirmation, Context, File Tree, Inline Citation, Message, Model Selector, Plan, Prompt Input, Queue, Reasoning, Sources, Stack Trace, Subagent, Suggestion, Task, Terminal, Test Results, Tool. The predecessor, Vercel's *AI SDK Elements*, is being deprecated.
- **Coupling to the AI SDK.** The pages show how to render each pattern *from AI SDK message parts*; there is also a `@shadcn/helpers` section for the AI SDK and TanStack AI. Whether a pattern accepts our own data (props) or only AI SDK parts is **to verify** per pattern. The plan assumes an adapter from our `TurnView` to the components, and no dependency on the `ai` package.

## From what we have to what we use

| Today | Becomes |
|---|---|
| `Shell` (sidebar from the route table, status bar) | **Sidebar** (nav, approvals badge with **Badge**), **Separator**, status as **Item** or a footer bar; **Tooltip** for icon-only entries |
| Sessions list and filter, `NewSessionDialog` | **Item** list or **Data Table**, **Input Group** (filter), **Empty**; **Dialog** + **Field** + **Model Selector** (replaces the plain `select` of `models.list`) |
| Chat: `TurnCard`, user and assistant messages | **Chat** (Message Scroller keeps the place while a reply streams) + **Message** + **Bubble**; actions (retry, regenerate, edit, branch) as message actions with **Button** and **Tooltip** |
| `reasoning` paragraph | **Reasoning** (or **Chain of Thought**) |
| `ToolCall` (`details` and `pre`) | **Tool** with **Code Block** for input and output; a failed call may use **Stack Trace** |
| Approval card inline and the approvals screen | **Confirmation** (approve or deny before the tool runs) inline; **Item** / **Card** list on the screen |
| Composer (`textarea`, send) and attach | **Prompt Input** with **Attachment**; **Suggestion** chips for an empty session |
| Turn footer: state, usage, cost | **Badge** for the state, **Context** for tokens against the window, cost as text |
| Details panel: children tree, branches, summaries | **Sheet** or **Resizable** panel; **Subagent** for a delegate run, **Task** or **Trace** for the steps; **Checkpoint** only if branch-from-message reads well as one (**to verify**) |
| Attachments, file view, citations | **Attachment**, **Progress** (the upload queue), **Table**, **Empty**; unit text in **Code Block** or **Typography** with **Pagination**; **Inline Citation** and **Sources** for hits and citations |
| Search (five modes, hit cards) | **Tabs** or **Toggle Group** for the mode, **Input Group**, **Item** cards, **Command** for a quick search from anywhere |
| Memory (facts, edit, remove, history) | **Data Table**, **Dialog** or **Sheet** for edit, **Alert Dialog** for remove, **Field** |
| Models, prices, usage | **Table** / **Data Table**, **Chart** for cost over time, **Select** for the grouping |
| Settings (describe, explain, doctor, type settings) | **Tabs**, **Field**, **Switch**, **Accordion** or **Collapsible**, **Alert** for warnings, **Code Block** for `explain` |
| Trace viewer | **Trace** (steps with running, error and pending states), **Code Block**, **Collapsible** |
| Inline `role="alert"` errors | **Alert** inline, **Toast** (Sonner) for transient failures |
| `styles.css` | Tailwind v4 and shadcn's CSS variables (the theme tokens); the file is deleted screen by screen |

Not used: Terminal, Test Results, File Tree, Plan, Queue (the agent has no workspace, tests or todo list in this product); the components that need a charting or calendar library unless a screen asks for them.

## What stays

The SDK and `createLocalClient` demo mode, the feed reducer and `TurnView`, TanStack Query, the hash router, the sidecar manager and the Tauri shell, `react-markdown` with its sanitising rules (an AI pattern that renders markdown must go through `Markdown.tsx`, or its renderer must pass the same malicious-payload test), the screen folder convention (`src/screens/<name>/`).

## Risks and open questions

1. **Tests in happy-dom.** Base UI and Radix use portals, floating positioning and observers (`ResizeObserver`, `matchMedia`). The 230 tests may need polyfills and some `getByRole` queries change (a menu opens in a portal). Phase 0 measures this before the choice is final.
2. **Vendored code against our guards.** `shadcn add` writes kebab-case files (`button.tsx`) and the AI patterns carry wire-looking strings (`"assistant"`, `"tool-call"`). The literal, naming and duplication guards scan `apps/*/src`: vendored folders (`src/components/ui`, `src/components/ai`) need a named exemption, like the existing ones for `Kinds.ts` and `Wire.ts`.
3. **Dark mode.** shadcn themes by a `.dark` class; we follow `prefers-color-scheme`. Either keep following the system (a tiny script sets the class) or add a toggle.
4. **Bundle and CSP.** The main chunk is already 623 kB (the protocol's zod schemas dominate). Base UI and Tailwind add some; the CSP allows inline styles, so Tailwind and the components work unchanged. Fonts must be bundled (no CDN).
5. **AI patterns and our data.** Unread pattern pages: props or AI SDK parts only? If a pattern needs `ai` types, we copy the markup and write our own props.
6. **Churn.** About 2,350 lines of markup are touched; the logic around them is not. The screens are independent after the foundation, so they can be rebuilt in parallel.

## Phases

- **0. Spike** (small, one agent): read the pattern pages for Message, Tool, Reasoning, Confirmation, Prompt Input, Context, Model Selector, Trace and Subagent; set up Tailwind v4 and `shadcn init` (Base UI) in the app; render one real `TurnView` through Message, Reasoning and Tool; run it in happy-dom with the existing test setup; measure the bundle; try it in the Tauri window. Output: go or no go on the base library, the adapter shape, the guard exemptions.
- **1. Foundation:** Tailwind, `components.json`, the `@/` alias (kept inside the app), theme tokens and dark mode, the base components the shell needs, `Sidebar` shell, test setup (polyfills), exemptions in the guards, a docs page.
- **2. Chat** (the most value): Chat, Message, Reasoning, Tool, Confirmation, Prompt Input, Attachment, Suggestion, Context, Model Selector, the details panel.
- **3. Sessions, approvals, dialogs, errors** (Dialog, Field, Alert, Toast).
- **4. Data screens:** attachments and files, search, memory, models and usage, settings, traces.
- **5. Cleanup:** delete `styles.css` and the per-screen CSS, accessibility and visual pass (light and dark, 720 px minimum width), bundle check, `docs/APP.md` rewritten.

Phases 2, 3 and 4 run as separate agents after phase 1.

## Decisions

Taken on 3 Dec 2026:

1. **Base library: Base UI**, shadcn's default (subject to the phase 0 result for the test environment).
2. **Dark mode: a toggle** (light, dark, system), the system setting being the default.
3. **Charts: Recharts through shadcn Chart** for usage and cost.
4. **Toasts: adopted** (shadcn Toast, Sonner) for transient errors and confirmations.
5. **Command palette: in this refactor** (shadcn Command): go to a screen, search sessions, new session, toggle the theme.
