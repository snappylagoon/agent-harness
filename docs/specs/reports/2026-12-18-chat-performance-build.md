Status: Implemented in an isolated worktree; focused behavior checks pass. Repository-wide guards/typecheck remain blocked by existing failures. Real-window performance has not been measured.

# Chat performance: first three improvements

Branch: `tbarracha/chat-performance`, based on `9be185ba00ef4b129c1e27498a51eff4e35ab696`. Worktree: `C:/Users/PC/orca/workspaces/agent-harness/chat-performance`. The investigation report remains in the original checkout; this change implements its first three recommendations.

## Behavior

1. `ChatScreen.tsx` derives history membership from stored data, live-turn identity and opening user text. Token deltas update the live overlay instead of scanning/copying the retained history. Only displayed cards resolve that overlay. The message rail holds stable history marks and receives its live preview separately; memoized navigation data stays valid. Stored metadata, first-send placeholders and optimistic branch keys keep their existing behavior.
2. `useFollow.ts` retains one canonical feed reducer in a local external store. Visible panes read the current snapshot; hidden panes read a cached lifecycle projection. Token-only progress advances canonical state without changing the hidden snapshot. Begin, stage changes, completion, cancellation, failure and clear still publish lifecycle changes. Completion/failure callbacks still run. Reveal reads the latest snapshot without reconnecting; unmount closes that view's feed. `PaneHost.tsx` supplies the existing dock visibility. Background feed reduction and query updates continue; this does not virtualize or unmount hidden chats.
3. The existing bus owner passes event data into invalidation. Turn events and session updates with a valid `session_id` replace known global detail prefixes with the key factory's session-specific keys. Shared snapshots retain their existing mappings. Missing/invalid identity and gap/reconnect recovery remain broad. Job/delegate facts remain broad because they can affect both child and parent; narrowing those would need both identities represented.

The visibility transition table and behavior documentation are in [APP.md](../../APP.md#chat). No prompt, tool description, storage schema, chrome geometry or event publisher changed.

## Verification

Focused development checks cover:

- 300 retained turns: four subsequent token batches update the live card with zero history-structure or history-rail rebuilds.
- Hidden streaming, completion, cancellation and failure: no token-driven hook render; lifecycle handling continues and reveal catches up.
- Stale batches for another turn leave the current follower unchanged.
- Two sessions with active query observers: a turn boundary does not refetch the other session's detail queries. Duplicate facts coalesce; shared list/usage/approval/summary keys remain; malformed identity falls back; gaps and reconnects recover.
- Independent live rail preview updates, existing rail navigation/jumps, optimistic regenerate/rollback, first-send placeholders and dock render behavior.

Passing runs include `TurnBoundaryRequests.test.ts` (9 tests), the targeted bus mapping/recovery cases (20), `FirstSendUi.test.tsx` + `FirstTurn.test.ts` + `DockRenders.test.tsx` (17), and `MessageRailUi.test.tsx` in its own process (13). A combined eight-file development run passed 80 tests and failed four rail DOM tests. The original checkout reproduces rail DOM failures when `FirstSendUi.test.tsx` precedes `MessageRailUi.test.tsx`; isolated rail tests pass, including the new live-preview case. This is a shared-process fixture limitation, not a clean combined-suite result.

Golden selection: `bun run golden --only=G00-guards,G00-docs,G00-typecheck --report=work/golden/chat-performance`.

| Check | Result |
|---|---|
| G00-docs | Passed |
| G00-typecheck | Failed in existing computer automation and host test contracts; app-only typecheck reproduces the computer receipt readonly-array error on the original checkout |
| G00-guards | 67 passed, 7 failed; reported sites are outside this change (identity spelling, capability literals, computer StopState truncation helper, plugin ratchets, cross-package imports, PluginManager/Commands nullable status, native Halves switch) |
| Full BusRefresh file | Two existing failures reproduced on the original checkout: unmapped SessionBranchSwitched and a synchronous native-half stop fixture used as a promise |
| App/test typechecks | Existing app/test errors remain; the final diagnostics contain no new errors in the new streaming tests or production changes |
| git diff --check | Passed |

The golden report and detailed logs are under `work/golden/chat-performance/` in this worktree. No full test suite, live model run, server or browser benchmark was started. No command went stale. The evidence supports reduced work counts and correct scoped behavior; it does not establish a measured frame-time improvement at 4K. Repository-wide validation remains red, so this is not a merge-ready gate result.
