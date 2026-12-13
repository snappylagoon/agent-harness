/**
 * The journal: the loop's commit events, as the rows of one turn. What each event writes, and what each record projects, is
 * described on `SessionJournal` (`SessionJournal.ts`).
 *
 * The code is in the files beside this one; this file keeps every name the journal exported: `JournalPolicy.ts` (what a
 * turn keeps of its graph's records), `JournalHeartbeat.ts` (the beat and what it picks up from other processes),
 * `JournalProjection.ts` (a title, a summary, the facts), `JournalState.ts` (what the parts share) and `SessionJournal.ts`
 * (the event writer).
 */

export { type HeartbeatHooks, type StartHeartbeatOptions } from "./JournalHeartbeat";
export { type JournalPolicy, journalPolicyOf, newJournalPolicy } from "./JournalPolicy";
export { STEERS, SessionJournal } from "./SessionJournal";
