Status: Verified implementation; base shadcn scope complete.

# Shared theme tokens verification

Baseline: `d3c8a712a4420f2278eccec8458c5ab82d1d575d` (after imported
`c3a97a2`). Worker branch: `shared-shadcn-tokens`, local workspace
`C:\Users\PC\orca\workspaces\agent-harness\shared-shadcn-tokens`.

## Result

`src/theme/tokens.css` owns the original theme block extracted from `src/index.css`:
dark variant, inline Tailwind color/font/radius mappings, light values and dark
values. A whitespace-normalized comparison with the baseline, excluding only the
eight new extension declarations, confirmed the original contract is identical.
The application rules after `@layer base` are also identical. No theme selection,
first-paint script, provider, dependency or lockfile was changed.

Input opts into `--radius-field`, `--size-field` and `--border-width` with its
original defaults. Selector/box controls and depth/noise remain documented hooks;
no adapters for other libraries or effects are claimed. See
[the contract](../../THEME_TOKENS.md).

## Checks

Commands ran with a task-specific log in `%TEMP%/shared-theme-<step>.log`, elapsed
output, a six-minute internal deadline and a two-minute stale-output watchdog.
Long commands ran in background command sessions; logs were read while active.

| Check | Result |
| --- | --- |
| `bun install --frozen-lockfile` | Pass; 652 packages; no lockfile changes; Bun reported one blocked postinstall, no approval needed for the completed checks |
| `bun test tests/app/Foundation.test.ts tests/app/DockTheme.test.ts` | 51 pass, 0 fail |
| `bun test tests/app/Ui.test.tsx -t 'theme menu'` | 6 pass, 0 fail; root classes, persistence, system selection and blocked storage |
| `bun run --cwd apps/agent-harness-app build` | Pass; Vite 8.4.1 production CSS emitted |
| `bun run --cwd apps/agent-harness-app typecheck` | Pass; app, app scripts and app tests |
| `bun run test:guards` | 43 pass, 0 fail, 579 filtered by the repository's guard runner |
| `bun run docs:check` | Pass; 58 documentation files |
| `git diff --check d3c8a712a4420f2278eccec8458c5ab82d1d575d` | Pass; full implementation diff against the plan baseline after removing the extra blank line at the end of tokens.css |

Bun 1.4.5 rejects `--reporter=verbose` (it supports `junit` and `dots`). The test
runs used the default detailed reporter, which prints each test. React's existing
`act(...)` warnings appeared in the theme menu suite (documented in APP.md).
Vite reported its unmodified config's native-loader warning and a large-chunk
warning. No product test failure was found; no unrelated fixes were made.
No step went stale or timed out. No full test suite was run.

## Production CSS in the browser

A temporary Bun server at `127.0.0.1:1437` served the production CSS and static
markup rendered by React DOM server from the actual Button, Input and Card
components. A second Input used caller classes `h-9 rounded-none border-0`.
The fixture contained no copied component classes or theme values. Orca's browser
evaluated assertions against `getComputedStyle` for both `html.light` and
`html.dark`, then repeated them after root inline token overrides.

| Observation | Light | Dark | Override in either mode |
| --- | --- | --- | --- |
| Button background | Original `oklch(0.205 0 0)` | Original `oklch(0.922 0 0)` | `rgb(15, 100, 200)` from `--primary` |
| Card background | Original white | Original `oklch(0.205 0 0)` | Unchanged |
| Input border color | Original `oklch(0.922 0 0)` | Original white at 15% | Unchanged |
| Input height/radius | 32px / 10px | 32px / 10px | 40px / 4px from field tokens |
| Input border width | Same as original Button's 1px CSS border | Same | 2px from `--border-width` |
| Button height/radius; Card radius | 32px / 10px; 14px | Same | Unchanged |
| Caller-styled Input height/radius/border | 36px / 0px / 0px | Same | Same; caller classes still win |
| Inherited font | Geist Variable, sans-serif | Same | Same |

The browser assertion returned `passed: true`. Production CSS normalizes OKLCH
values to Lab; assertions compared rendered color pixels rather than requiring
the original CSS spelling. At the browser's scale the 1px CSS borders computed to
0.666667px on both the unchanged Button and adapted Input; the 2px override
computed to 2px. This is pixel quantization, not a changed default.

To repeat: build the app, render these component exports with
`renderToStaticMarkup`, link `dist/assets/index-*.css`, and compare their computed
styles before/after toggling the root class and applying `--primary`,
`--radius-field`, `--size-field` and `--border-width` overrides. Disable transitions
while sampling. This is a CSS/component contract check, not a screenshot review
of every application screen or a native Tauri run.

The fixture had a five-minute deadline and a 30-second heartbeat. Its server
stopped normally, its browser tab was closed, and port 1437 was confirmed no
longer listening. The main desktop, sidecar and port 1420 were left alone.
