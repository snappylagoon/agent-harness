import { Button } from "@/components/ui/button";

import { chipText } from "./Changes";
import { showTurnChanges } from "./Focus";
import { useTurnChanges } from "./useTurnChanges";

// The chip on a turn card ("3 files +12 -4"): what the turn changed in the working folder. The list is the session's one (every card reads the same query entry, not one call each);
// a turn with no changed file, a folder with no snapshots and a failed read show nothing. A press opens or focuses the Changes pane on this turn.

export function TurnChip({ sessionId, turnId }: { sessionId: string; turnId: string }) {
  const { turns } = useTurnChanges(sessionId);
  const turn = turns.find((one) => one.turnId === turnId);
  const text = turn === undefined ? null : chipText(turn);
  return text === null ? null : (
    <Button type="button" size="xs" variant="outline" data-slot="turn-changes-chip" title="Show these changes" onClick={() => showTurnChanges(sessionId, turnId)}>
      {text}
    </Button>
  );
}
