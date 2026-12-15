import { useLocalization } from "@agent-harness/i18n/react";

import { usePresenceViewers } from "./Presence";
import type { Viewer } from "./Presence";

// The chat header's row of who else looks at the chat (initials, then a count) and who types ("X is typing"). One bounded, nonwrapping row: it takes the
// shared chrome control height and truncates. The person is named by the id the host knows (`person_id`).

const SHOWN = 3;

/** The people of some viewers, once each, in order. */
export function peopleOf(viewers: readonly Viewer[]): readonly { readonly personId: string; readonly typing: boolean }[] {
  const seen = new Map<string, boolean>();
  for (const one of viewers) {
    seen.set(one.personId, (seen.get(one.personId) ?? false) || one.typing);
  }
  return [...seen].map(([personId, typing]) => ({ personId, typing }));
}

const initialsOf = (personId: string): string => personId.trim().slice(0, 2).toUpperCase();

export function PresenceBar({ sessionId }: { readonly sessionId: string }) {
  const { engine } = useLocalization();
  const people = peopleOf(usePresenceViewers(sessionId));
  if (people.length === 0) {
    return null;
  }
  const typing = people.filter((one) => one.typing);
  const typingText = typing.length === 0 ? null : typing.length === 1 ? engine.t("app.notifications.presenceTyping", { name: typing[0]!.personId }) : engine.t("app.notifications.presenceTypingMany", { count: typing.length });
  return (
    <div data-testid="presence-bar" className="presence-bar flex h-(--chrome-control-height) min-w-0 shrink items-center gap-2 overflow-hidden whitespace-nowrap text-xs text-muted-foreground">
      <ul aria-label={engine.t("app.notifications.presenceViewers", { count: people.length })} className="flex shrink-0 items-center -space-x-1">
        {people.slice(0, SHOWN).map((one) => (
          <li key={one.personId} title={one.personId} className="flex size-6 items-center justify-center rounded-full border bg-muted text-[10px] font-medium text-foreground">
            {initialsOf(one.personId)}
          </li>
        ))}
        {people.length > SHOWN ? <li className="pl-2 text-[10px]">+{people.length - SHOWN}</li> : null}
      </ul>
      {typingText === null ? null : (
        <span role="status" data-testid="presence-typing" className="truncate">
          {typingText}
        </span>
      )}
    </div>
  );
}
