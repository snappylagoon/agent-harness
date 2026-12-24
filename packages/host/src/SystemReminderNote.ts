import type { SessionNoteContext } from "./Notes";
import type { NoteSection } from "./NoteSection";

export async function sessionSection(context: SessionNoteContext): Promise<NoteSection> {
  const sessionId = typeof context.session?.id === "string" && context.session.id !== "" ? context.session.id : null;
  const children = context.runningChildren === undefined ? [] : await context.runningChildren();
  return {
    fields: {
      ...(sessionId === null ? {} : { session_id: sessionId }),
      time: context.now().toISOString(),
      running_subagents: children.map((child) => ({ session_id: child.session_id, agent: child.agent, state: child.state })),
    },
    always: ["time", "running_subagents"],
  };
}
