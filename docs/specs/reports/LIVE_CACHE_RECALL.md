# Live cache check of memory recall on Bedrock

Status: built and run (2026-12-07). `feature/cache-improvement` at aec5030 against the base commit 3c1c112 (`feature/workspace-folders`), the same script file on both. AWS profile `root-dev`, region eu-west-1, model `bedrock-eu:eu.anthropic.claude-haiku-5-5` (512 token cache minimum), on this machine (Windows 11). It checks phase C3 of [CACHE_IMPROVEMENT_PLAN.md](../CACHE_IMPROVEMENT_PLAN.md): does a turn that is given recalled facts still read the previous turn's cached prefix.

Commands (one run each, ten turns, `maxOutputTokens` 200, default cache settings: one cache point at the end of the last user message):

```
AWS_PROFILE=root-dev AWS_REGION=eu-west-1 AWS_DEFAULT_REGION=eu-west-1 bun scripts/CacheRecallLive.ts bedrock-eu:eu.anthropic.claude-haiku-5-5 10 120   # in the cache-improvement worktree (aec5030)
AWS_PROFILE=root-dev AWS_REGION=eu-west-1 AWS_DEFAULT_REGION=eu-west-1 bun scripts/CacheRecallLive.ts bedrock-eu:eu.anthropic.claude-haiku-5-5 10 120   # the same file copied into a detached worktree at 3c1c112, no change
```

## Setup

- One session of the `chat` graph. Its type's settings: `graph.memory = { enabled: false, recall: { enabled: true, judge: false } }`, runtime `{ graph: "chat" }`. Judge off, so a recall costs no model call; extraction off, so nothing is learned during the run. Sources are the session's own facts (the default), search is lexical (no embedder), so no extra service and no embedding call.
- Twelve facts seeded by hand into the session (`newSessionMemory`, four topics of three facts, each about 60 tokens, all holding the topic's four distinctive words). Their source turn is a turn of a second, empty session, so it is never one of the turns the session is handed (the gate drops a fact of a handed turn). Turn N names the words of topic `(N-1) mod 4`, so the three facts of that topic pass the words' relevance floor (0.4) and are injected on every turn (about 250 tokens). The agent is built with `graphKind("chat").graphFor(config.graph)`, which puts `MemoryRecall` first in the loop.
- The system text is about 24 rules with a unique label (about 1.1k tokens), just over the cache minimum, so the recalled body is a visible share of the prompt. Recall was confirmed on each turn from the `memory.recalled` event (chosen facts), not assumed.
- Columns: `reread = cacheRead(N) / (cacheRead(N-1) + cacheWrite(N-1))`, the share of what the previous turn had in cache that this turn read again; `lost` is the difference in tokens. The hit rate is `cacheRead / (input + cacheRead + cacheWrite)`, computed inline.

## Results

Branch, aec5030 (recall replayed in place on later turns):

| turn | cacheRead | cacheWrite | uncached in | hit | recall | reread | lost |
|---|---|---|---|---|---|---|---|
| 1 | 2189 | 2400 | 8 | 48% | yes | - | - |
| 2 | 2400 | 512 | 4 | 82% | yes | 52% | 2189 |
| 3 | 2912 | 511 | 4 | 85% | yes | 100% | 0 |
| 4 | 3423 | 446 | 4 | 88% | yes | 100% | 0 |
| 5 | 3869 | 448 | 4 | 90% | yes | 100% | 0 |
| 6 | 4317 | 486 | 4 | 90% | yes | 100% | 0 |
| 7 | 4803 | 458 | 4 | 91% | yes | 100% | 0 |
| 8 | 5261 | 446 | 4 | 92% | yes | 100% | 0 |
| 9 | 5707 | 448 | 4 | 93% | yes | 100% | 0 |
| 10 | 6155 | 461 | 4 | 93% | yes | 100% | 0 |

Base, 3c1c112 (recall on the current turn only):

| turn | cacheRead | cacheWrite | uncached in | hit | recall | reread | lost |
|---|---|---|---|---|---|---|---|
| 1 | 4637 | 2634 | 12 | 64% | yes | - | - |
| 2 | 2822 | 3034 | 8 | 48% | yes | 39% | 4449 |
| 3 | 0 | 3231 | 4 | 0% | yes | 0% | 5856 |
| 4 | 0 | 3381 | 4 | 0% | yes | 0% | 3231 |
| 5 | 0 | 3576 | 4 | 0% | yes | 0% | 3381 |
| 6 | 0 | 3713 | 4 | 0% | yes | 0% | 3576 |
| 7 | 0 | 3861 | 4 | 0% | yes | 0% | 3713 |
| 8 | 0 | 3970 | 4 | 0% | yes | 0% | 3861 |
| 9 | 0 | 4121 | 4 | 0% | yes | 0% | 3970 |
| 10 | 0 | 4270 | 4 | 0% | yes | 0% | 4121 |

Mean from turn 3 on (the first two turns are distorted, see below): branch hit 90%, reread 100%; base hit 0%, reread 0%. Recall injected on 10 of 10 turns in both runs. No step went stale; each run took 15 to 19 s.

## What it shows

- With recall firing on every turn, the new code reads the whole of what the previous turn cached: reread is 100% from turn 3 on, and `cacheRead` grows turn by turn (2.9k to 6.2k) while each turn writes only about 450 new tokens (its own message, the recalled facts of its topic and the answer).
- The base reads nothing at all from turn 3 on: every turn rewrites its whole prompt (3.2k to 4.3k tokens, growing), hit rate 0%. This is worse than the "previous turn's body falls out of the prefix" the plan predicted: by default the only cache point is at the end of the last user message, and that point's prefix contained the previous turn's recall message. A later turn that no longer has that message does not match any cache point, so even the system text, which is unchanged, is not read. (With `cachePrefixPoints` on, a point after the system text would still have hit; that was not run here.)
- So the answer to the question asked is yes: with recall, turn N+1 reads turn N's body on the branch and does not on the base, measured with real Bedrock numbers.

## What it does not show

- Turns 1 and 2 of both runs are not clean. The model hit `maxOutputTokens=200` on a turn's first call ("answer cut off") and the loop made a second call, so the turn's counts add two calls and the second call's read is the first call's write. That is why branch turn 1 shows a read of 2189 and branch turn 2 a reread of 52%, and base turn 1 and 2 are mixed too (base turn 2 also had a cut-off). The reread is only trusted from turn 3, where each turn was a single call.
- It does not prove the judge case: the judge was off. With the judge on, the chosen ids are stored on the record the same way, so the replay should be the same, but that run was not made.
- Recall was always the same shape (three small facts from the session's own memory, lexical). It does not cover facts of the tenant's other sessions, an embedder, a changing set of facts when the same turn is resumed, nor a window or summary dropping a turn that had a recall.
- The default 5 minute lifetime was not crossed, and `cachePrefixPoints` and `cacheTtl` were off, so the base's 0% is the default-settings behaviour, not the worst or best case of every setting.
- The facts were seeded by hand, not extracted, so extraction and the embedding drain are untouched. A conversation of ten short turns says nothing about long ones.
- One run per side (plus a 3 turn smoke run on the branch, before the log above): no repeat, so the exact token counts will differ a little from run to run, the pattern (0% against 100%) is what is not noise.

## Cost

Three live runs of Haiku 5.5 on `root-dev`: a 3 turn smoke run and the two ten turn runs. About 46 thousand input tokens written to cache in total (branch about 6.6k, smoke 3.2k, base about 36k) and about 53 thousand read, plus roughly 6 thousand output tokens (many turns hit the 200 token cap). A few cents.

## Files

- `scripts/CacheRecallLive.ts`: the script. Usage `bun scripts/CacheRecallLive.ts <model> [turns=8] [stepTimeoutSeconds=120] [db]`; exits 1 when a turn spent no tokens or recall never injected, `STALE: <step>` on a step past its timeout. It removes its database file at the end (on Windows the file can stay locked until the process exits; the next run removes it).
- The base was run from a temporary worktree at 3c1c112 with only this file copied in; no export name differed, so nothing was adapted. The worktree was removed afterwards.
