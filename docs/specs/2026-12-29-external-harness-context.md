Status: Implemented 2026-12-29. External turns default to skills-only selection and no history replay. See [COMPACTION.md](../COMPACTION.md) and [HARNESSES.md](../HARNESSES.md).

# External harness context: memories and skills only

An external harness (`claude_code`, `pi`, `codex`, `grok`, `antigravity`) runs its own loop, own system prompt, own tools and own compaction. What we send it today is a second context on top of that: the earlier chat replayed as text and, when it does not fit, compacted with the loop's own pass (`compactedForReplay`), which also makes a turn-summary call per departing turn. This plan sends an external harness only what it cannot rebuild: instructions, inline skills, recalled memory, notes and the skills our catalogue picked for this request. A skill's tools are loaded only once the agent loads that skill.

## Problem today

- `CliHarness.hosted` (`packages/agent/src/harness/cli/Harness.ts:417`) and `AcpHarness.signals` (`packages/harnesses/src/acp/AcpHarness.ts:263`) call `compactedForReplay` before every new harness session, then `conversationPrompt` appends "The conversation so far: ..." (`cli/Prompt.ts:288`).
- Over the trigger, `compactedForReplay` runs `compactStep`, which makes `compaction.context` and `summaries.turn` model calls; the records and stored blocks exist only to replay history.
- `writeSkills` (`cli/Harness.ts:265,534`) writes every skill, including `on_demand` and `disableModelInvocation` ones, into the CLI's own skill directory; `AiCliHost` (`cli/Host.ts:60`) then removes our `skills` tool because the CLI has a native skill loader (Claude Code `Skill`, Pi `read`).
- `CatalogCheck.unloaded` (`default/nodes/CatalogCheck.ts:69`) offers unloaded tools to the catalogue pick, including `viaSkill` entries (a skill's own tools), so a pick can load a skill's tools without the skill being loaded.
- A resumed native session (`--resume`, `thread/resume`, `session/load`) already gets no history: it is the shape every external turn should have.

## Decisions

| # | Decision |
|---|---|
| D1 | An external harness gets instructions, inline skills, recalled memory, notes, catalogue-picked skill suggestions and the current message. No earlier history, no replay compaction, no turn summaries for replay. |
| D2 | Memory is unchanged: unjudged recall injected per turn, `memory.extract` after every external turn. |
| D3 | Skills are chosen by the existing `catalogue.select` operation. The pick is skills-only and never loads a tool. A skill's tools load only once the agent loads that skill. |
| D4 | External harnesses load skills through our `skills` tool over MCP, also for Claude Code and Pi, whose native skill loader is no longer used. No skill directories are written for them. |
| D5 | The old path (history replayed and compacted) stays behind one setting, `compaction.context.options.replay_history`, default `false`. |
| D6 | Resumed native sessions are untouched: they are the no-replay case already. |

## Context flow

```text
BEFORE (external turn)
  TurnExecute: hydrate all turns (records only); recallCandidates (budgeted, unjudged)
  AiSignalHarness.run: recallInto -> memory record
  CliHarness / AcpHarness:
    promptContextResolved (all messages) -> compactedForReplay -> compactStep
       -> summaries.turn calls, compact block, history_compacted
    conversationPrompt: instructions + inline skills + memory + notes
                        + "The conversation so far: ..." (+ omission notice)
    writeSkills: every skill written to disk; the CLI's Skill tool lists them all
    AiCliHost: deletes our skills tool when the CLI has a native one

AFTER (external turn, replay_history off)
  TurnExecute: hydrate all turns (records only, no model call); recallCandidates
  AiSignalHarness.run:
    recallInto            -> memory record (unjudged, as today)
    CatalogCheck (skills) -> catalogue.select -> catalog_selected + skills_suggested
    (graph harnesses unchanged: the graph owns catalogue.select)
  CliHarness / AcpHarness:
    promptContextResolved (turn messages only)
    no compactedForReplay
    conversationPrompt: instructions + inline skills + memory + notes
                        + "Skills that may fit this request: ..." + current message
    no skill directories; our skills tool always offered
  next turn: skillsLoadedIn(transcript) -> that skill's tools in resolveTools -> offered over MCP
```

| `replay_history` | native session | prompt |
|---|---|---|
| off (default) | new or resumed | instructions + inline skills + memory + notes + skill suggestions + message |
| on | new | as above plus replayed history, compacted by `compactStep` over the trigger |
| on | resumed | as off (the harness already holds the history) |

## Changes

### 1. The setting (D5)

- `packages/core/src/operations/Options.ts` `CompactionOptionsSchema`: `replay_history: z.boolean()` with the description "Send earlier history to an external harness, compacting it when it does not fit. Off: instructions, skills, recalled memory and the current message only. External harnesses only."
- `packages/core/src/operations/Names.ts`: `optionDefaults.replay_history = false` on `compaction.context`.
- One reader, `replayHistoryOf(operations)`, next to `packages/agent/src/default/compaction/Budget.ts` (which already reads `compaction.context`), used by both `conversationPrompt` and `compactedForReplay` so the two cannot disagree.
- `apps/agent-harness-app/src/features/settings/SettingsSections.tsx` Compaction view (around line 437): one switch row, "Replay history to external harnesses".

### 2. Prompt and replay (`packages/agent/src/harness/cli/`)

- `Prompt.ts` `conversationPrompt`: `replayHistory` defaults to `replayHistoryOf(context.settings.operations)`; an explicit `false` from a resumed binding still wins. `requestParts` keeps its parts.
- `Prompt.ts` `requestParts`: add the suggestion note, `skillsSuggestedIn(context.turn.messages)?.text`, next to `recalledText(recalled.facts)`. The notes block stays (notes are framing, not history).
- `Replay.ts` `compactedForReplay`: return `context` at once when `replayHistoryOf` is false. The `history_compacted` signal (`Signals.ts:172`, `Drive.ts:664`) stays: the setting can turn replay back on.
- `Prompt.ts` `promptContextResolved`: resolve stored attachments over `context.turn.messages` when replay is off, over `context.messages` when on.
- The call sites in `cli/Harness.ts` and `AcpHarness.ts` stay as they are; with the default they become no-ops. The `limits` / `documentedHarnessModelLimits` plumbing stays (the setting still needs it).

### 3. The catalogue pick for external turns (D3)

- `CatalogCheck.ts` `unloaded()`: a skill's tools are never catalogue candidates, so skip entries where `toolset.catalog.get(name)?.viaSkill === true` (the filter `catalogText` at `Catalog.ts:55-77` already applies). This rule holds for both paths.
- `CatalogCheck` gains a pick mode, `tools_and_skills` (default) or `skills`. In `skills` mode `chooseInput` sends `tools: []`, and `record` / `shortcut` never call `selectTools`.
- New `packages/agent/src/harness/Catalog.ts` exporting `prepareExternalSkills(context, step)`. It restores declared tools for previously loaded skills, then runs `new CatalogCheck({ picks: "skills" })` when `catalogue.select` is enabled and the harness reports `capabilities.graph === false`, and does nothing otherwise. Same `skip_when_at_most` shortcut, same `catalog_selected` / `skills_suggested` records, same `UsageCategory.Context` / `UsagePart.ToolSelection` ledger entry.
- `harness/Port.ts` `AiSignalHarness.run`: `recallInto` -> `prepareExternalSkills` -> `signals`.
- Cost: one model call per external turn when there are more candidates than `skip_when_at_most`; none when the shortcut applies or the aspect is off.

### 4. Skills: one loader, no directories (D4)

- `cli/Harness.ts:265`: drop the `writeSkills` call and the `skillsArgv(...)` argument; delete `writeSkills` (`:534`).
- `cli/Host.ts:60-64`: drop the block that deletes our `skills` tool for a native-skill CLI; it stays offered for every external harness, so a load is visible (`SkillsTaken.add`, `skillsLoadedIn`) and its tools load.
- `IAiCliBinding`: remove `skillsHome` and `skillsArgv`; drop them from `ClaudeCode.ts:399-405`, `Pi.ts:178-183` and `codex/Binding.ts:185-191`. `skillsBuiltin` goes too if `AiCliHost` no longer reads it.
- Nothing else changes for loading: `SkillsTool.ts:69-86` marks the load and names its tools; `Turn.ts:308,329` puts the `SKILL_TURN_TOOLS` of loaded skills into `alreadyLoaded`; `Generate.loadSkillTools` keeps the loop loading them in the same turn.

### 5. Memory (D2): no change

`recallInto` (`Drive.ts:492`), the candidate budget in `TurnExecute.ts:322` and the after-turn `memory.extract` job stay as they are.

## Steps

1. `s1` the setting: schema, default, `replayHistoryOf`, the two gates in `Prompt.ts` and `Replay.ts`.
2. `s2` `promptContextResolved` narrowing (turn messages when replay is off).
3. `s3` `CatalogCheck` `viaSkill` filter and pick mode; `harness/Catalog.ts`; wire into `AiSignalHarness.run`.
4. `s4` the suggestion note in `requestParts`.
5. `s5` skills: drop `writeSkills`, `skillsHome`, `skillsArgv`; keep our `skills` tool offered.
6. `s6` tests.
7. `s7` docs: [COMPACTION.md](../COMPACTION.md) (External harnesses section and options table), [HARNESSES.md](../HARNESSES.md) (skill directories, replay bound, the sessions/history matrix row, the binding interface list, known limits), [CONFIGURATION.md](../CONFIGURATION.md) defaults line; `bun run docs:check`.
8. `s8` the app settings row, then `bun run golden --tier=fast` and `bun run test:guards`.

## Tests

- `tests/sessions/ExternalHarnessCompaction.test.ts`, rewritten to its new intent: an external harness turn makes no `summaries.turn` or `compaction.context` call and never makes a block; memory extraction still runs; the prompt carries the recalled facts and the skill suggestion, not earlier chat.
- `tests/agent/HistoryReplay.test.ts`: the six replay cases run with `replay_history: true`; one new case for the default proves no model call, no `history_compacted` and no history in the prompt.
- `tests/agent/CliHarnessContext.test.ts`: the replay-limit cases set `replay_history: true`; a new case shows an on-demand skill as a suggestion only, its tools absent until it is loaded.
- `tests/agent/SectionedNote.test.ts` unchanged (`replayHistory: false` stays valid).
- New: `CatalogCheck` never offers a `viaSkill` tool; `AiSignalHarness.run` runs the pick for a graph-less harness and not for the internal one; no skill directory is written and our `skills` tool is offered for Claude Code and Pi.

## Known limits

- **One-turn lag on external harnesses.** `startServing` captures the tool list once (`tools/Serve.ts:129`), so a skill loaded through our `skills` tool during turn N has its tools in `step.toolset.specs`, and offered over MCP, from turn N+1. The loop still loads them inside the same turn.
- External catalogue selection suggests skills only, including for progressive agents. It never loads tools.
- Switching harness stays consistent: the transcript is ours and whole; a `replay_history: true` turn can still replay it.
- Turning `replay_history` on brings the replay compaction back, with its `summaries.turn` calls.
