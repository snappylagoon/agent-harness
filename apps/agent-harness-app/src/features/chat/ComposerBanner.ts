import { assertNever } from "@agent-harness/client-sdk";

// The alert above the message box that belongs to the edit of a queued message: none, the edit was lost, or a renew of its lease failed
// (the edit goes on). One value, so the two cannot show together, and each has its own title. `visibleAlert` picks the one alert shown when
// a command problem is there as well.

export const BannerKind = { None: "none", EditLost: "edit_lost", RenewFailed: "renew_failed" } as const;
export type BannerKind = (typeof BannerKind)[keyof typeof BannerKind];

export type Banner =
  | { readonly kind: typeof BannerKind.None }
  | { readonly kind: typeof BannerKind.EditLost }
  | { readonly kind: typeof BannerKind.RenewFailed; readonly message: string };

export const NO_BANNER: Banner = { kind: BannerKind.None };

export const BannerEventType = {
  /** The lease is gone: the text stays in the box and was not saved. */
  Lost: "lost",
  /** A renew failed for a reason other than a lost lease (a network blip): the edit goes on. */
  RenewFailed: "renew_failed",
  /** A renew went through: a failed renew is forgotten; a lost edit stays (it is over). */
  Renewed: "renewed",
  /** The edit began, was saved or was cancelled: whatever was raised belonged to the edit before. */
  Cleared: "cleared",
} as const;
export type BannerEvent =
  | { readonly type: typeof BannerEventType.Lost }
  | { readonly type: typeof BannerEventType.RenewFailed; readonly message: string }
  | { readonly type: typeof BannerEventType.Renewed }
  | { readonly type: typeof BannerEventType.Cleared };

export function reduceBanner(state: Banner, event: BannerEvent): Banner {
  switch (event.type) {
    case BannerEventType.Lost:
      return { kind: BannerKind.EditLost };
    case BannerEventType.RenewFailed:
      // a lost edit is the worse news: a blip after it does not replace it
      return state.kind === BannerKind.EditLost ? state : { kind: BannerKind.RenewFailed, message: event.message };
    case BannerEventType.Renewed:
      return state.kind === BannerKind.RenewFailed ? NO_BANNER : state;
    case BannerEventType.Cleared:
      return NO_BANNER;
    default:
      return assertNever(event, "banner event");
  }
}

export type Alert = { readonly title: string; readonly message: string };

const LOST =
  "The time to edit the queued message ran out, or it is not waiting any more, so nothing was saved. Your text is in the box: send it as a new message, or edit again.";

/** The one alert to show: the lost edit, else a command's problem, else a failed renew. */
export function visibleAlert(banner: Banner, commandProblem: Alert | null): Alert | null {
  switch (banner.kind) {
    case BannerKind.EditLost:
      return { title: "Edit not saved", message: LOST };
    case BannerKind.RenewFailed:
      return commandProblem ?? { title: "Could not keep the edit open", message: banner.message };
    case BannerKind.None:
      return commandProblem;
    default:
      return assertNever(banner, "banner");
  }
}
