import { z } from "zod";

import { defineMethod, methodsOf } from "../Method";
import { Scope } from "../Scopes";
import { HARNESS_PREFIX } from "../wire/Prefixes";
import { Count, Id } from "../wire/Primitives";

// What each turn changed in the session's working folder, its diff and its undo (docs/HOST.md, "Turn changes"). The host answers
// `{ off: reason }` when there are no snapshots (no folder, snapshots disabled, a folder too large); that is a result, not an error.

const str = z.string();

/** Why there are no snapshots. */
export const TurnChangesOff = z.object({ off: str.meta({ description: "The reason: no_folder, home_or_root, too_many_files, disabled, git_failed ..." }), detail: str.optional() });

const ChangeStatus = z.enum(["added", "modified", "deleted", "renamed"]);

/** A file a turn changed. */
export const TurnChangeFile = z.object({
  path: str,
  status: ChangeStatus,
  from: str.optional().meta({ description: "The old path of a rename" }),
  added: Count.nullable().meta({ description: "Lines added; null for a binary file" }),
  removed: Count.nullable().meta({ description: "Lines removed; null for a binary file" }),
});

/** One line of a hunk: the `DiffLine` of the protocol (`kind`: same, removed, added). */
const HunkLine = z.object({ kind: z.enum(["same", "removed", "added"]), text: str });

/** A file of a turn with its unified hunks. */
export const TurnChangeDiffFile = TurnChangeFile.extend({
  binary: z.boolean(),
  hunks: z.array(z.object({ header: str.meta({ description: "The `@@ -a,b +c,d @@` line" }), lines: z.array(HunkLine) })),
});

const sessionId = Id;
const turnId = Id;
const TURN_CHANGES = `${HARNESS_PREFIX}/sessions/{session_id}/turn-changes`;

export const turnChanges = methodsOf([
  defineMethod({
    method: "sessions.turn_changes.list",
    transport: "rest",
    rest: { verb: "GET", route: TURN_CHANGES, status: 200 },
    summary: "What each ended turn changed in the working folder: the files and the lines added and removed, oldest turn first; `{ off }` when there are no snapshots",
    params: z.strictObject({ session_id: sessionId }),
    result: z.union([
      z.object({ turns: z.array(z.object({ turn_id: turnId, files: z.array(TurnChangeFile), added: Count, removed: Count })) }),
      TurnChangesOff,
    ]),
    errors: ["session_not_found", "session_forbidden"],
    scope: Scope.TurnChangesRead,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "sessions.turn_changes.diff",
    transport: "rest",
    rest: { verb: "GET", route: `${TURN_CHANGES}/{turn_id}`, status: 200 },
    summary: "The unified diff of one turn, of one file (`path`) or all of them; `{ off }` when there are no snapshots",
    params: z.strictObject({ session_id: sessionId, turn_id: turnId, path: str.min(1).optional().meta({ description: "One file of the turn (query); all of them without it" }) }),
    result: z.union([z.object({ turn_id: turnId, files: z.array(TurnChangeDiffFile) }), TurnChangesOff]),
    errors: ["session_not_found", "session_forbidden", "turn_not_found"],
    scope: Scope.TurnChangesRead,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "sessions.turn_changes.undo",
    transport: "rest",
    rest: { verb: "POST", route: `${TURN_CHANGES}/{turn_id}/undo`, status: 200 },
    summary: "Put the files of a turn back (or of it and every later turn: `after`): all or nothing, refused `turn_changes_conflict` when a file changed since or another session works in the same folder; recorded as an audit event",
    params: z.strictObject({ session_id: sessionId, turn_id: turnId, after: z.boolean().default(false).meta({ description: "Undo this turn and every turn after it" }) }),
    result: z.union([z.object({ undone: z.array(z.object({ path: str, status: ChangeStatus, from: str.optional() })) }), TurnChangesOff]),
    errors: ["session_not_found", "session_forbidden", "turn_not_found", "turn_changes_conflict"],
    scope: Scope.TurnChangesUndo,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: false,
  }),
]);
