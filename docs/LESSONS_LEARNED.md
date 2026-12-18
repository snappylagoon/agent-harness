# Lessons learned

Short records of faults that came back. Each one says the symptom, the cause, the fix and the rule that stops it. Add a record when a fault happens twice.

## The app does not start: "Module node:crypto has been externalized for browser compatibility"

**Symptom.** The window shows "The app did not start". The text says `Module "node:crypto" has been externalized for browser compatibility. Cannot access "node:crypto.createHash" in client code`, with a file in `packages/core/src` in the stack. It happened on 2026-12-16 and again on 2026-12-18.

**Cause.** Vite builds the app for a browser. It replaces each `node:` and `bun:` module with a stub that throws when code reads from it. A file the app reaches (directly, or through another file or a barrel) must therefore not import a `node:` or `bun:` module. The app reached such a file by one of two routes:

| Date | Route | Fix |
|---|---|---|
| 2026-12-16 | `index.ts` of `packages/core` exported the profile hash, which uses `node:crypto` | The hash moved to its own file; commit `890ea9d1` |
| 2026-12-18 | The browser and computer revision files went back into the same barrel; a second route came from `TurnStage.ts`, which imported `packages/agent/src/records/Outcome.ts`, which imported the whole core barrel for `assertNever` | Subpath exports `@agent-harness/core/BrowserProfileRevision` and `.../ComputerProfileRevision`; `Outcome.ts` imports `assertNever` from `@agent-harness/protocol/Never` |

**Rules.**

- Server-only code (hashing, files, processes, `bun:`) lives in its own file. Never re-export it from a barrel (`index.ts`) that the app can import. Import it by its subpath (`@agent-harness/core/<File>`, listed in `exports` of the package).
- In a file the app reaches, import the one thing you need from its own module or subpath. Do not import the whole `@agent-harness/core` barrel for a small helper.
- Run `bun test tests/guards/BrowserSafeImports.test.ts` after a change to a barrel, or to an import in a file under `apps/agent-harness-app/src` that points outside the app. It names the first chain from the app to the offending `node:` import.
- A copy of a file that has such a rule keeps the rule: the computer revision file was copied from the browser one, and its barrel line was copied with it.
