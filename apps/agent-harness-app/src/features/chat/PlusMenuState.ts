import { assertNever } from "@agent-harness/client-sdk";
import type { PlusSub } from "./ClientActions";


export const PlusKind = { Closed: "closed", Open: "open" } as const;
export type PlusState = { readonly kind: typeof PlusKind.Closed } | { readonly kind: typeof PlusKind.Open; readonly sub: PlusSub | null };

export const PLUS_CLOSED: PlusState = { kind: PlusKind.Closed };

export const PlusEventType = {
  Opened: "opened",
  Closed: "closed",
  SubOpened: "subOpened",
  SubClosed: "subClosed",
} as const;
export type PlusEvent =
  | { readonly type: typeof PlusEventType.Opened; readonly sub: PlusSub | null }
  | { readonly type: typeof PlusEventType.Closed }
  | { readonly type: typeof PlusEventType.SubOpened; readonly sub: PlusSub }
  | { readonly type: typeof PlusEventType.SubClosed; readonly sub: PlusSub };

export function reducePlus(state: PlusState, event: PlusEvent): PlusState {
  switch (event.type) {
    case PlusEventType.Opened:
      return { kind: PlusKind.Open, sub: event.sub };
    case PlusEventType.Closed:
      return PLUS_CLOSED;
    case PlusEventType.SubOpened:
      return state.kind === PlusKind.Open ? { kind: PlusKind.Open, sub: event.sub } : state;
    case PlusEventType.SubClosed:
      return state.kind === PlusKind.Open && state.sub === event.sub ? { kind: PlusKind.Open, sub: null } : state;
    default:
      return assertNever(event, "plus menu event");
  }
}
