Status: Foundation built and verified; app runtime pilot integration remains with owner B. Runtime APIs and migration policy: [LOCALIZATION.md](../LOCALIZATION.md).

## 1. Problem Summary

| Scope | Decision | Questions |
|---|---|---|
| Shared UI translation | Lingui 6.13; compiled ICU; English default; development en-XA | None |
| Platform boundary | Inject detection/persistence; separate region/timezone/currency | None |

## 2. Current Flow Graph

`App.tsx -> React UI -> inline English (apps/agent-harness-app/src)`

`app build -> Vite 8 / React plugin 6 -> browser bundle (apps/agent-harness-app/package.json)`

## 3. Expected Behaviour & Flow Graph

`explicit preference / injected detection -> negotiateLocale -> loading -> compiled catalog -> ready`

`loading -> failure -> failed + previous usable locale; superseded / aborted -> previous ready`

| ID | Rule | Observable outcome |
|---|---|---|
| R1 | English bundled; pseudo development only | Offline English unchanged; OS pseudo ignored |
| R2 | Latest request owns activation | Late completion cannot change locale; abort retains usable catalog |
| R3 | Stable feature IDs and named ICU values | Generation rejects duplicate IDs, invalid ICU and placeholder drift |
| R4 | Separate runtime and tooling | Core bundle has no React, Node or compiler |
| R5 | Independent formatting preferences | Region/timezone/currency never inferred from UI language |
| R6 | React instance per app | Provider updates through owning instance; no global singleton |

## 4. Key Changes

| Owner | Rule | Proof required |
|---|---|---|
| Foundation A: packages/i18n, dependencies, catalogs, docs | R1–R6 | Focused tests, generation drift check, browser bundle, typechecks |
| App B: app provider, settings, pilot descriptors | R1, R3, R5, R6 | App tests/typecheck/build |
| Coordinator: APP docs and integration | R1–R6 | Combined review |

## 5. Implementation Steps

- [x] R3/R4 — dependency and public export milestone; Lingui official documentation and version check.
- [x] R1/R2/R5 — engine, reducer, locale negotiation and formatting; focused transition tables.
- [x] R3 — deterministic extraction/compilation/typing/pseudo; invalid-input tests.
- [x] R6 — React binding using Lingui provider; lifecycle tests.
- [x] Integration — guards, docs, package/root/app typechecks, app build and Vite fixture importing the new package.
- [x] Limitations — no real translated languages, global RTL layout, plugin SDK expansion or native Rust parity.
