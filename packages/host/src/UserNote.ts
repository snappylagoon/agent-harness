import { pathsOf } from "./GitNote";
import type { NoteSection } from "./NoteSection";
import type { SessionNoteContext } from "./Notes";

export async function userNote(context: SessionNoteContext): Promise<NoteSection | null> {
  const set = context.settings.notes?.user;
  let name = set?.name ?? null;
  let email = set?.email ?? null;
  const path = pathsOf(context)[0];
  if ((name === null || email === null) && path !== undefined) {
    const git = await context.git.identity(path);
    name ??= git.name;
    email ??= git.email;
  }
  if (name === null && email === null) {
    return null;
  }
  return { fields: { user: { ...(name === null ? {} : { name }), ...(email === null ? {} : { email }) } } };
}
