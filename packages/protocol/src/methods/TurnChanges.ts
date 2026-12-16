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
const BRANCH_CHANGES = `${HARNESS_PREFIX}/sessions/{session_id}/branch-changes`;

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
    method: "sessions.branch_changes.list",
    transport: "rest",
    rest: { verb: "GET", route: BRANCH_CHANGES, status: 200 },
    summary: "What the branch of each repo of the session's task folder changed since its recorded base: the files with their line counts (capped: `truncated` and `omitted`); `{ off }` when the session has no task folder",
    params: z.strictObject({ session_id: sessionId }),
    result: z.union([
      z.object({
        repos: z.array(
          z.object({
            repo: str.meta({ description: "The folder name of the repo worktree" }),
            branch: str.nullable().meta({ description: "The checked out branch; null on a detached head" }),
            base: str.nullable().meta({ description: "The recorded base the diff starts from; null when none resolves" }),
            files: z.array(z.object({ path: str, status: ChangeStatus, added: Count.nullable(), removed: Count.nullable() })),
            truncated: z.boolean(),
            omitted: Count,
          }),
        ),
      }),
      TurnChangesOff,
    ]),
    errors: ["session_not_found", "session_forbidden"],
    scope: Scope.TurnChangesRead,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "sessions.branch_changes.diff",
    transport: "rest",
    rest: { verb: "GET", route: `${BRANCH_CHANGES}/diff`, status: 200 },
    summary: "The unified diff of one file of the branch against its recorded base (cut at a size cap: `truncated`); `{ off }` when the session has no task folder",
    params: z.strictObject({ session_id: sessionId, path: str.min(1).meta({ description: "The file (query)" }), repo: str.min(1).optional().meta({ description: "The repo worktree folder name (query); needed when several repos have the file" }) }),
    result: z.union([TurnChangeDiffFile.extend({ repo: str, truncated: z.boolean() }), TurnChangesOff]),
    errors: ["session_not_found", "session_forbidden"],
    scope: Scope.TurnChangesRead,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "sessions.turn_changes.undo",
    transport: "rest",
    rest: { verb: "POST", route: `${TURN_CHANGES}/{turn_id}/undo`, status: 200 },
    summary: "Put the files of a turn back (or of it and every later turn: `after`) in every repo of the task folder, by checkpoint ref: all or nothing, refused `turn_changes_conflict` when a file changed since or a later turn runs, `task_folder_required` when the session is not in a task folder; recorded as an audit event",
    params: z.strictObject({ session_id: sessionId, turn_id: turnId, after: z.boolean().default(false).meta({ description: "Undo this turn and every turn after it" }) }),
    result: z.union([z.object({ undone: z.array(z.object({ path: str, status: ChangeStatus, from: str.optional() })) }), TurnChangesOff]),
    errors: ["session_not_found", "session_forbidden", "turn_not_found", "turn_changes_conflict", "task_folder_required"],
    scope: Scope.TurnChangesUndo,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: false,
  }),
]);
