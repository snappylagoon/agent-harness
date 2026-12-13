import type { AiTurnNote } from "@agent-harness/agent";

import { pathsOf } from "./GitNote";
import { NoteName } from "./NoteName";
import type { SessionNoteContext } from "./Notes";

/**
 * The user note: the name and email of the person, from the `notes.user` setting and, for a field the setting leaves out, from git config
 * of the session's first folder. Unknown fields are left out; nothing known tells nothing. It is off unless `notes.enabled` names it.
 */
export async function userNote(context: SessionNoteContext): Promise<AiTurnNote | null> {
  const set = context.settings.notes?.user;
  let name = set?.name ?? null;
  let email = set?.email ?? null;
  const path = pathsOf(context)[0];
  if ((name === null || email === null) && path !== undefined) {
    const git = await context.git.identity(path);
    name ??= git.name;
    email ??= git.email;
  }
  const lines = [...(name === null ? [] : [`name: ${name}`]), ...(email === null ? [] : [`email: ${email}`])];
  if (lines.length === 0) {
    return null;
  }
  return { name: NoteName.User, text: context.redact(lines.join("\n")), idle: false };
}
