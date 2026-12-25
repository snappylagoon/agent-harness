import { assertNever } from "@agent-harness/client-sdk";

import { emptyLiveTurn } from "../../feed/Reducer";
import { LiveTurnPhase } from "../../feed/TurnStatus";
import { viewOfLive } from "../../feed/TurnView";
import type { TurnView } from "../../feed/TurnView";
import { SendStep } from "./SendSteps";


export const firstTurnId = (externalRef: string): string => `first:${externalRef}`;

export const isFirstTurnId = (turnId: string): boolean => turnId.startsWith("first:");

export const firstSlotKey = (externalRef: string): string => `first-slot:${externalRef}`;

export function phaseOfSendStep(step: SendStep): LiveTurnPhase {
  switch (step) {
    case SendStep.Create:
      return LiveTurnPhase.CreatingSession;
    case SendStep.Attach:
    case SendStep.Start:
      return LiveTurnPhase.PreparingRequest;
    default:
      return assertNever(step, "send step");
  }
}

type Held = { readonly turn: { readonly id: string; readonly externalRef: string | null } };

export const storedFirst = (items: readonly Held[] | undefined, externalRef: string): Held["turn"] | null => items?.find((item) => item.turn.externalRef === externalRef)?.turn ?? null;

export function firstTurnView(externalRef: string, text: string, phase: LiveTurnPhase = LiveTurnPhase.StartingAgent): TurnView {
  const id = firstTurnId(externalRef);
  return viewOfLive(emptyLiveTurn(text, id, phase), id);
}

export const slotOf = (turnId: string, firstRef: string | null, storedFirstId: string | null): string | null =>
  firstRef !== null && (turnId === firstTurnId(firstRef) || turnId === storedFirstId) ? firstSlotKey(firstRef) : null;

export const hasUserMessage = (view: TurnView): boolean => view.userMessages.length > 0;

export const withFirstText = (view: TurnView, text: string): TurnView =>
  hasUserMessage(view) ? view : { ...view, userText: text, userMessages: [{ messageId: null, text, attachments: [], skills: [] }] };
