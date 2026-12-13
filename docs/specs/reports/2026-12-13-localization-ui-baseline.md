Status: Verified on 2026-12-13. All eleven selected UI failures reproduce on reviewed pre-localization base `678bd41c7be6edd063f12a2b2d1e0e7596253137`; no new localization regression found in this comparison.

# Localization pilot UI failure baseline

This closes the missing baseline evidence in the app pilot report. It compares the original pilot log and a fresh run of integrated app head `2d6e1875824db82cf6f2ec45d028b9c0e97767d3` against an isolated source archive of the reviewed base. Application source and test assertions were not changed. This does not claim that the full suite passes or that unrelated navigation behavior was repaired.

## Selection and execution

Both fresh runs used Bun 1.4.5 and this exact selection:

```text
bun test tests/app/Ui.test.tsx -t 'The composer|The sidebar|notifications|landing|shell navigation'
```

The baseline child process working directory was the absolute archived root `.tmp/localization-baseline-task_1cb085e6e442`; the integrated child used the normal checkout root. The logged runner set `Bun.spawn`'s `cwd` option directly and passed `test` as the first Bun argument. Both commands had a 180-second overall deadline, elapsed output, and a 120-second no-output watchdog. The tests emitted their default named per-test output.

| Source | Pass | Fail | Filtered out | Duration | Log under checkout `.tmp/` |
| --- | ---: | ---: | ---: | ---: | --- |
| Archived `678bd41c` | 23 | 11 | 759 | 24.86s | `localization-baseline-selection-exact.log` |
| Integrated `2d6e187` | 23 | 11 | 759 | 22.78s | `localization-integrated-selection-confirmation.log` |
| Original pilot run | 23 | 11 | 759 | 33.28s | `localization-ui-regression.log` |

All three runs selected the same 34 tests. An automated comparison removed ANSI styling and elapsed prefixes, then matched each failing test name, error, expected/received lines (including regex expectations), and source location where the runner supplied one. All eleven matched. Expect-call counts differ because polling retries depend on timing; that does not change the failure assertions.

## Source isolation and resolution proof

`git archive --format=tar` exported the exact base into the owned fixture, without changing branches, resetting, stashing, or modifying the integration checkout. All forty archived workspace packages were linked to their own archived directories. Only installed external dependencies were shared through filesystem junctions, including React 19.3.1 and testing-library/react 16.3.3; no workspace package junction targeted current app/domain source. Per-workspace external dependency links supplied app-only dependencies such as react-query.

The resolution probe ran with the archived root as `cwd`. For each internal specifier, `Bun.resolveSync` and `realpathSync` had to equal the expected archived file or the probe failed. It checked App, ShellNavigation, WorkspaceNavigation, demo Backend, public SDK, SDK testing entry and the `@/components/ui/button` alias. For example, `@agent-harness/app/App` resolved to the archived `apps/agent-harness-app/src/App.tsx`, not the current App or a workspace symlink outside the fixture. The executed baseline failure stacks also name archived `tests/app/` files.

Sixteen relevant source/config files were independently verified against the base commit's Git blob IDs, including those seven resolved entries, original Dom helper, Ui/Sidebar/Landing/Foundation/Sessions UI test sources, and root TypeScript/Bun configuration. Representative hashes:

| Archived file | Verified Git blob |
| --- | --- |
| `apps/agent-harness-app/src/App.tsx` | `86308f2ef7efb6a426e9cd58fe204270596d8ae6` |
| `apps/agent-harness-app/src/layout/ShellNavigation.tsx` | `561e38686cb7de7cc77435c50d77b395d15059ea` |
| `tests/app/Dom.ts` | `c55aa754b3fca7c59ef2028f4f55cf7cbdd5810d` |
| `tests/app/Ui.test.tsx` | `b8cda39df0061a9e036261c9805706c661483fb8` |
| `tsconfig.base.json` | `84241ff4b5e3ac5c62ffc09ff5eea3e676831ee3` |

The complete source paths and hashes are retained in `.tmp/localization-baseline-resolution.json`; `.tmp/localization-baseline-comparison.json` retains the per-case three-way comparison. Setup, resolution and comparison command logs use the same `localization-baseline-` prefix.

## Per-case classification

Every row is **inherited**: the baseline and integrated runs fail at the same assertion, and the original pilot log matches too.

| Test | Failure on both base and integration | Classification |
| --- | --- | --- |
| sessions > the list filters by what is typed, and the home path opens the new-session landing | Cannot find text `Budget review`; `Ui.test.tsx:132:16` | Inherited |
| command palette > New session opens the landing with its composer; Toggle theme flips the theme | Expected `#/sessions`; received `#/chats/new` | Inherited |
| new-session landing > the first message creates the session with the chosen model and reasoning level, starts its turn and opens it | Expected regex `^#\/sessions\/session-\d+$`; received `#/chats/sessions/session-5` | Inherited |
| new-session landing > a first message whose turn fails to start is retried on the session it created: no second session is made | Expected the same old session URL regex; received `#/chats/sessions/session-5` | Inherited |
| new-session landing > the palette's new-session address keeps the landing and drops the query | Expected `#/sessions`; received `#/chats/new` | Inherited |
| chat header > the New session button goes to the landing | Expected `#/sessions`; received `#/chats/new` | Inherited |
| shell navigation > header, content and bottom footer keep the navigation order on settings | Expected `#/sessions`; received `#/chats`; `SidebarUi.tsx:60:80` | Inherited |
| shell navigation > Chats leaves settings and selects the real sidebar segment | Expected saved segment `chats`; received `null`; `SidebarUi.tsx:71:80` | Inherited |
| shell navigation > Projects leaves settings and selects the real sidebar segment | Cannot find label `Search session list`; `SidebarUi.tsx:69:13` | Inherited |
| shell navigation > a mobile segment opens the sheet with one compact rail and same-route Home closes it | Cannot find navigation named `Shell`; `SidebarUi.tsx:152:30` | Inherited |
| sidebar > the New chat button opens the landing with its composer | Expected `#/sessions`; received `#/chats/new` | Inherited |

The observed URL and saved-segment expectations predate canonical workspace routing. This comparison establishes inheritance, not the desired replacement assertions or a navigation repair. Those changes remain outside the bounded localization pilot.

## Launch corrections, staleness and cleanup

The first attempt placed Bun's `--cwd` before `test`; Bun dispatched the package's `test` script and started broader discovery. Its exact owned process tree was stopped at about 28 seconds, and that partial run is excluded from all results above. A second narrow attempt exposed a missing react-query link in the archive and stopped immediately; completing the external dependency links resolved the fixture setup issue. Neither setup attempt is classified as a product/UI failure.

No valid comparison step went stale or hit its deadline. The owned archive and temporary source/dependency fixture were removed after preserving logs, source-resolution evidence and comparison output. No server, browser, native/provider session, main checkout or other worker was changed by this follow-up. The resulting tracked change is this evidence report and its specs-index entry only.
