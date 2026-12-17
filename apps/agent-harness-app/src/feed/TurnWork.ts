import { delegationsOf } from "../features/subagents/Rows";
import { TurnStage } from "./TurnStage";
import type { TurnView } from "./TurnView";

// What of one turn is "work" and what stays in the open (docs/APP.md, "Working and Worked for"). One pure derivation from the `TurnView`; the chat only draws it.
//
//   part (in order)                                   placement   why
//   reasoning block                                   drawer      a step
//   assistant text that is not the last message       drawer      said between steps
//   tool call (not a delegation, not waiting)         drawer      a step
//   tool call that starts a sub-agent                 outside     its row is a result the person follows
//   tool call waiting for an approval or an answer    outside     a person must see it: never hidden in a closed drawer
//   a message said while the turn worked, a report    outside     what came in is drawn where it came
//   the last assistant text, nothing of work after it final       the answer
//
//   phase     when                                         the drawn turn
//   Queued    live and not started (`pending`)             nothing above the messages
//   Working   live (running, or waiting for a person)      "Working for Ns", every step listed, the spinner
//   Worked    ended and at least one step                  ONE row "Worked for X", closed until the person opens it
//   Plain     ended and no step                            no row: the answer (and the error) as they are

export const Placement = { Drawer: "drawer", Outside: "outside", Final: "final" } as const;
export type Placement = (typeof Placement)[keyof typeof Placement];

export const WorkPhase = { Queued: "queued", Working: "working", Worked: "worked", Plain: "plain" } as const;
export type WorkPhase = (typeof WorkPhase)[keyof typeof WorkPhase];

export type TurnWork = {
  /** The placement of each part of the turn, by index. */
  readonly placements: readonly Placement[];
  /** The index of the part that is the final message, or null (the turn ended on a step, or is still going). */
  readonly final: number | null;
  /** What folds: the parts placed in the drawer, plus a reasoning block still open. */
  readonly steps: number;
  readonly phase: WorkPhase;
};

/** A tool call a person must see (it waits for an approval or an answer), or one the view does not hold (it draws nothing). */
const isWaiting = (view: TurnView, callId: string): boolean => view.tools[callId] === undefined || view.tools[callId]!.status === "awaiting_approval";

export function workOf(view: TurnView): TurnWork {
  const delegated = new Set(delegationsOf(view).map((one) => one.callId));
  const placements: Placement[] = view.parts.map((part) => {
    switch (part.kind) {
      case "tool":
        return delegated.has(part.callId) || isWaiting(view, part.callId) ? Placement.Outside : Placement.Drawer;
      case "user":
      case "report":
        return Placement.Outside;
      case "text":
      case "reasoning":
        return Placement.Drawer;
    }
  });
  // The final message is the last text that no step follows.
  let final: number | null = null;
  for (let at = view.parts.length - 1; at >= 0; at -= 1) {
    if (placements[at] === Placement.Outside) continue;
    if (view.parts[at]!.kind === "text") {
      final = at;
      placements[at] = Placement.Final;
    }
    break;
  }
  const steps = placements.filter((one) => one === Placement.Drawer).length + (view.reasoning === "" ? 0 : 1);
  return { placements, final, steps, phase: phaseOf(view, steps) };
}

function phaseOf(view: TurnView, steps: number): WorkPhase {
  if (view.live) return view.state === TurnStage.Pending ? WorkPhase.Queued : WorkPhase.Working;
  return steps > 0 ? WorkPhase.Worked : WorkPhase.Plain;
}

/** The text of the final message, or null. */
export function finalTextOf(view: TurnView, work: TurnWork): string | null {
  const part = work.final === null ? undefined : view.parts[work.final];
  return part?.kind === "text" ? part.text : null;
}

/** How long the turn worked, in ms: an ended turn from its own two times (stable across reloads), a live one up to `now`. Null when the clock is not known. */
export function elapsedOf(view: Pick<TurnView, "live" | "startedAt" | "endedAt">, now: number): number | null {
  const start = view.startedAt ?? null;
  if (start === null) return null;
  const end = view.live ? now : (view.endedAt ?? null);
  return end === null ? null : end - start;
}

/** "7s", "1m 16s", "1h 2m"; a zero part is left out ("1m", "1h"); null for a missing or negative length. */
export function formatElapsed(ms: number | null | undefined): string | null {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return null;
  const total = Math.floor(ms / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) return minutes === 0 ? `${hours}h` : `${hours}h ${minutes}m`;
  if (minutes > 0) return seconds === 0 ? `${minutes}m` : `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}
