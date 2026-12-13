Status: Built and verified on 2026-12-13; shared base shadcn contract and Input field adapter. See reports/2026-12-13-shared-theme-tokens.md and ../THEME_TOKENS.md.

# Shared theme tokens for base shadcn

## 1. Problem Summary

- Scope: shared CSS theme contract for the existing shadcn/Base UI desktop app.
- Decisions: preserve shadcn names, light/dark/system selection, current default appearance and component APIs.
- Decisions: no daisyUI dependency, ReUI installation, other-library adapters, theme-builder screen, persistence redesign or UI redesign.
- Decisions: retain the agreed additional shape/sizing/effect vocabulary; document which controls components actually consume.
- Questions: None.

## 2. Current Flow Graph

```mermaid
flowchart LR
  Init[public/theme-init.js: first paint] --> Root[html.light or html.dark]
  Choice[ThemeToggle / ThemeProvider] --> Theme[features/theme/Theme.ts: applyTheme]
  Theme --> Root
  Storage[localStorage: agent-harness-theme] --> Theme
  Root --> CSS[src/index.css: values and Tailwind mappings]
  CSS --> Components[components/ui: shadcn / Base UI]
  CSS --> Dock[features/layout: dock theme]
```

| Evidence | Observed responsibility |
| --- | --- |
| apps/agent-harness-app/src/index.css:9 | Tailwind mappings, light/dark values, radius scale; application styles follow |
| apps/agent-harness-app/src/features/theme/Theme.ts:8 | Existing preference key, system resolution and root class application |
| apps/agent-harness-app/src/components/ui/button.tsx | Semantic color utilities; size variants and radius utilities |
| tests/app/Foundation.test.ts:35 | Existing theme-choice and initialization coverage |
| tests/app/DockTheme.test.ts | Dock integration with shared semantic colors |

## 3. Expected Behaviour & Flow Graph

```mermaid
flowchart LR
  Choice[Existing first-paint and theme-selection owners] --> Root[Existing html classes]
  Root --> Tokens[Shared theme stylesheet: R1 / R2]
  Tokens --> Utilities[Tailwind semantic mappings: R3]
  Utilities --> UI[Existing shadcn / Base UI and dock components]
  Edit[Edit a theme value] --> Tokens
  Tokens --> Contract[Documented extension controls and limits: R4]
```

| ID | Rule | Observable outcome |
| --- | --- | --- |
| R1 | One owner for base shadcn theme values and their Tailwind mappings | Imported shared stylesheet replaces duplicated definitions in index.css; both modes resolve complete tokens |
| R2 | Preserve default values, radius scale, fonts, theme preference and first-paint behavior | Existing screens and theme toggle retain their appearance and behavior |
| R3 | Keep shadcn's public token names and utilities | Background/foreground, card, popover, primary, secondary, muted, accent, destructive, border, input, ring, sidebar and chart utilities resolve from the shared contract |
| R4 | Provide documented theme-authoring extensions without naming collisions | Radius-field/selector/box, size-field/selector, border-width, depth and noise have defined defaults and honest consumption notes; --border stays a color |
| R5 | Limit integration to base shadcn | No new UI library, provider abstraction, ReUI-specific palette, dependency or lockfile change |
| R6 | Prove token resolution and preserve existing behavior | Production CSS builds; representative actual components follow token overrides and mode changes; focused existing theme checks pass |

## 4. Key Changes

| Owner | Rule | Proof required |
| --- | --- | --- |
| apps/agent-harness-app/src/theme/tokens.css (proposed; worker may choose a clearer existing location) | R1, R3, R4; canonical theme values, semantic mappings and defaults | Single owner; no undefined or circular CSS aliases; emitted production CSS resolves |
| apps/agent-harness-app/src/index.css | R1, R2; import shared stylesheet, preserve application rules | Diff preserves default token values and styling |
| Existing components/ui owners, only if needed | R2, R4; minimal consumers for category controls | Preserve default dimensions and component APIs; no broad restyle or blanket slot overrides |
| docs/APP.md, docs/README.md if a new page is needed | R4, R5; theme-authoring contract and compatibility limits | Document standard tokens versus application extensions and actual consumers |
| Existing focused app tests; minimal new regression if needed | R2, R6 | Existing Foundation and DockTheme coverage; actual compiled CSS/runtime evidence for shared token behavior |
| docs/specs/SHARED_THEME_TOKENS_PLAN.md and docs/specs/README.md | R1-R6; execution status | Status updated to built only after required checks pass; resulting behavior described in docs/ |

## 5. Implementation Steps

- [x] R1-R3: inspect CSS consumers and extract the existing contract into one imported stylesheet; retain standard names, values, font and radius behavior.
- [x] R4: add shape/sizing/effect extension defaults; avoid alias cycles between @theme names and runtime properties; do not redefine a runtime property as an alias to itself.
- [x] R4: select minimal useful existing consumers where safe; explicitly document extensions that remain available for future component adapters, especially depth/noise; do not claim automatic third-party consumption.
- [x] R2: retain the current Theme.ts, ThemeProvider and theme-init behavior unless a demonstrated dependency requires a small change.
- [x] R5: keep ReUI semantic extensions, daisyUI packages and other library adapters outside this milestone.
- [x] R6: run focused theme tests with detailed output (Bun 1.4.5 rejects --reporter=verbose; default reporter used); build the app; verify emitted CSS or a browser-rendered representative component in light/dark and under a token override.
- [x] Integration: run bun run test:guards and bun run docs:check; run the app typecheck if relevant; record pre-existing failures separately without unrelated fixes.
- [x] Integration: use internal command timeouts, background logs and progress reports for long checks; one full bun test at a time; stop and report logs stale for two minutes.
- [x] Integration: update implementation docs and plan status; review the final diff and commit verified implementation milestones on the worker branch.
- [x] Limitations: no visual redesign, theme-builder UI, theme registration framework, other-library adapter or guaranteed effect of extension tokens on unadapted third-party components.
