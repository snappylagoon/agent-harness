# Composer pills and skill loading: build report

Status: Built and merged into the integration branch `feature/composer-pills-p1` (2026-12-17). Not yet proved on a real desktop: the live run of `tests/e2e/ComposerPills.webview2.ts` is pending. Plan: [the composer pills plan](../2026-12-16-composer-pills-and-skill-loading-plan.md).

## Built

| Step | What | Key files |
|---|---|---|
| pl0 | The optional `references` list `[{ kind, id, label? }]` on `turns.start` and `turns.steer`; `ContextReferenceKind` (`skill`, `file`, `folder`, `image`); catalogue, `openapi.json`, demo mirror | `packages/core/src/ContextReferenceKind.ts`, `packages/protocol/src/methods/Turns.ts`, `apps/agent-harness-app/src/demo/Backend.ts` |
| pl1 | The host merges typed skill references with the `$name` scan (typed first, each name once); `ignored_references`; unresolved skills do not fail the turn; the session event `skill.loaded` | `packages/sessions/src/Commands.ts`, `packages/host/src/methods/Commands.ts` |
| pl1b | A skill body is its own text part with `source: { kind: "skill", name }`; the stored user message stays as typed | `packages/core/src/Messages.ts`, `packages/sessions/src/Commands.ts` |
| pl2 | Deferred tools named in `allowed-tools` are loaded for the turn (`AiToolsLoaded` by `skill`); the others warn in the agent event `skill.tools_checked`; never a grant | `packages/agent/src/Catalog.ts`, `packages/agent/src/events/Kinds.ts` |
| pl3 | Reference pills for `$` and `@` in the CodeMirror box: `pills()`, `removePill`, validity facets | `apps/agent-harness-app/src/features/editor/` |
| pl4 | Picker Enter rules: a row is picked and never sent; `PickerKey.Hold` while the list loads; no row sends the text | `apps/agent-harness-app/src/features/chat/PickerState.ts` |
| pl5 | Send builds `references` from the pills and passes them to `turns.start` | `apps/agent-harness-app/src/features/chat/SendSteps.ts` |
| pl6 | Chips for known `$skill` tokens in sent messages; the `skill.loaded` row and the unresolved warning row | `apps/agent-harness-app/src/features/chat/MessageChips.ts`, `ReferenceChip.tsx` |
| pl8 | Compaction re-attaches the newest skill bodies to the summary, within a budget | `packages/agent` summarize path, `docs/COMPACTION.md` |
| pl9 | Skill roots from `.dsh`, `.agents`, `.agent`, `.claude`, `.codex` and the person folders; `origin` gains `claude`, `dsh`, `agents`, `codex`, `antigravity` (`SkillOrigin`) | `packages/core/src/SkillOrigin.ts`, `packages/plugin-skills/src/Directory.ts` |
| pl10 | The live desktop spec and its docs (written, not run) | `tests/e2e/ComposerPills.webview2.ts` |
| pl7 | Docs pass: `docs/EDITOR.md`, `APP.md`, `COMMANDS.md`, `PROTOCOL.md`, the catalogue, `CHANGELOG.md`, the plan status, this report | `docs/` |

The pl7 pass also repaired `docs/EDITOR.md` (a merge had pasted a second copy of its head into the reference pills section) and a damaged heading in `docs/APP.md`. It set the loop event count to 45 in `docs/PROTOCOL.md` and the catalogue.

## Pending

- **The real desktop proof.** Run `tests/e2e/ComposerPills.webview2.ts` with `LIVE=1` and `AWS_PROFILE=root-dev`. A person must first run `aws sso login --profile root-dev`. Not run.
- **The live golden steps** G07, G30, G41 and G60a to G60c. They need credentials. Not run.
- **The loop event count in code.** `packages/protocol/src/ws/Feed.ts` (comments) and `tests/protocol/Registry.test.ts` and `Messages.test.ts` still say 44 loop events and 13 session events. The code has 45 and 14. The final run must update them.

## Known failures that exist without this work

These fail on unchanged `dev`. This work did not cause them.

- G00-typecheck: 4 `Uint8Array` errors in `tests/host/ModelApiLocal`, `tests/host/SpeechLibrary`, `tests/host/SpeechModel` and `tests/spikes/AudioCppLive`.
- `tests/app/Ui.test.tsx`: 6 failures (sidebar and layout menus, plugin slots, the rail button).
