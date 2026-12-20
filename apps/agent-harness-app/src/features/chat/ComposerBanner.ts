import { assertNever } from "@agent-harness/client-sdk";


export const BannerKind = { None: "none", EditLost: "edit_lost", RenewFailed: "renew_failed" } as const;
export type BannerKind = (typeof BannerKind)[keyof typeof BannerKind];

export type Banner =
  | { readonly kind: typeof BannerKind.None }
  | { readonly kind: typeof BannerKind.EditLost }
  | { readonly kind: typeof BannerKind.RenewFailed; readonly message: string };

export const NO_BANNER: Banner = { kind: BannerKind.None };

export const BannerEventType = {
  Lost: "lost",
  RenewFailed: "renew_failed",
  Renewed: "renewed",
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
