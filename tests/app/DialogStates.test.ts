import { describe, expect, test } from "bun:test";

import { BannerEventType, BannerKind, NO_BANNER, reduceBanner, visibleAlert } from "@agent-harness/app/features/chat/ComposerBanner";
import type { Banner, BannerEvent } from "@agent-harness/app/features/chat/ComposerBanner";
import { NO_POPUP, PopupEventType, PopupKind, plusOf, reducePopup } from "@agent-harness/app/features/chat/ComposerPopup";
import type { Popup, PopupEvent } from "@agent-harness/app/features/chat/ComposerPopup";
import { PlusEventType, PlusKind } from "@agent-harness/app/features/chat/PlusMenuState";
import { CLOSED_SESSION_DIALOG, SessionDialogEventType, SessionDialogKind, reduceSessionDialog, sessionOfDialog, settingsIdOfDialog } from "@agent-harness/app/features/sessions/SessionDialog";
import type { SessionDialog } from "@agent-harness/app/features/sessions/SessionDialog";
import { Overlay, OverlayEventType, reduceOverlay } from "@agent-harness/app/screens/chat/Overlay";
import { FactDialogEventType, FactDialogKind, NO_FACT_DIALOG, reduceFactDialog } from "@agent-harness/app/screens/memory/FactDialog";
import type { FactDialog } from "@agent-harness/app/screens/memory/FactDialog";

// The dialogs of the app as one value each: opening replaces, a close only closes the dialog it names, so two are never open together.

const alpha = { id: "a", title: "Alpha" };
const beta = { id: "b", title: "Beta" };
const fact = { id: "f1", sessionId: "s1", statement: "x", tags: [] } as never;

describe("session dialog", () => {
  const rename: SessionDialog = { kind: SessionDialogKind.Rename, session: alpha };
  const settings: SessionDialog = { kind: SessionDialogKind.Settings, sessionId: "a" };
  test.each([
    ["rename opens on a closed menu", CLOSED_SESSION_DIALOG, { type: SessionDialogEventType.Open, dialog: rename }, rename],
    ["settings replaces an open rename: never both", rename, { type: SessionDialogEventType.Open, dialog: settings }, settings],
    ["rename replaces archive of another row", { kind: SessionDialogKind.Archive, session: beta } as SessionDialog, { type: SessionDialogEventType.Open, dialog: rename }, rename],
    ["close of the open one closes", rename, { type: SessionDialogEventType.Close, kind: SessionDialogKind.Rename }, CLOSED_SESSION_DIALOG],
    ["a late close of a replaced dialog is ignored", settings, { type: SessionDialogEventType.Close, kind: SessionDialogKind.Rename }, settings],
  ] as const)("%s", (_name, state, event, expected) => {
    expect(reduceSessionDialog(state as SessionDialog, event as never)).toEqual(expected as never);
  });

  test("each dialog sees only its own target", () => {
    expect(sessionOfDialog(rename, SessionDialogKind.Rename)).toEqual(alpha);
    expect(sessionOfDialog(rename, SessionDialogKind.Archive)).toBeNull();
    expect(settingsIdOfDialog(rename)).toBeNull();
    expect(settingsIdOfDialog(settings)).toBe("a");
  });
});

describe("chat overlay", () => {
  test.each([
    [Overlay.None, OverlayEventType.Open, Overlay.Settings, Overlay.Settings],
    [Overlay.Settings, OverlayEventType.Open, Overlay.Attachments, Overlay.Attachments],
    [Overlay.Attachments, OverlayEventType.Close, Overlay.Attachments, Overlay.None],
    [Overlay.Settings, OverlayEventType.Close, Overlay.Attachments, Overlay.Settings],
  ] as const)("%s + %s %s -> %s", (state, type, which, expected) => {
    expect(reduceOverlay(state, { type, overlay: which })).toBe(expected);
  });
});

describe("fact dialog", () => {
  const add = { kind: FactDialogKind.Add, draft: { kind: "fact", newKind: "", statement: "" } } as const;
  const remove = { kind: FactDialogKind.Remove, choice: { fact, withHistory: false } } as const;
  test.each([
    ["open add", NO_FACT_DIALOG, { type: FactDialogEventType.Open, dialog: add }, add],
    ["open remove over add: never both", add, { type: FactDialogEventType.Open, dialog: remove }, remove],
    ["a change of the open draft", add, { type: FactDialogEventType.Change, dialog: { ...add, draft: { ...add.draft, statement: "hi" } } }, { ...add, draft: { ...add.draft, statement: "hi" } }],
    ["a change for a dialog that is not open is ignored", remove, { type: FactDialogEventType.Change, dialog: add }, remove],
    ["close of the open one", remove, { type: FactDialogEventType.Close, kind: FactDialogKind.Remove }, NO_FACT_DIALOG],
    ["close of another kind is ignored", remove, { type: FactDialogEventType.Close, kind: FactDialogKind.Add }, remove],
  ] as const)("%s", (_name, state, event, expected) => {
    expect(reduceFactDialog(state as FactDialog, event as never)).toEqual(expected as never);
  });
});

describe("composer popup", () => {
  const plus = (sub: string | null): Popup => ({ kind: PopupKind.Plus, sub: sub as never });
  const open = (popup: Popup): PopupEvent => ({ type: PopupEventType.Open, popup: popup as never });
  const meter: Popup = { kind: PopupKind.Meter };
  const subOpened = (sub: string): PopupEvent => ({ type: PopupEventType.Plus, event: { type: PlusEventType.SubOpened, sub: sub as never } });
  const plusClosed: PopupEvent = { type: PopupEventType.Plus, event: { type: PlusEventType.Closed } };
  test.each([
    ["meter opens on nothing", NO_POPUP, open(meter), meter],
    ["the meter while the + menu is open replaces it: one popup", plus(null), open(meter), meter],
    ["help replaces the meter", { kind: PopupKind.Meter } as Popup, open({ kind: PopupKind.Help, search: "x" }), { kind: PopupKind.Help, search: "x" }],
    ["the + menu opened by a command takes over from the meter", meter, { type: PopupEventType.Plus, event: { type: PlusEventType.Opened, sub: "tools" as never } }, plus("tools")],
    ["a submenu of the + menu opens inside it", plus(null), subOpened("tools"), plus("tools")],
    ["a submenu event while another popup shows changes nothing", meter, subOpened("tools"), meter],
    ["the + menu closing itself", plus("tools"), plusClosed, NO_POPUP],
    ["the + menu closing late while the meter shows keeps the meter", meter, plusClosed, meter],
    ["close of the showing popup", { kind: PopupKind.Meter } as Popup, { type: PopupEventType.Close, kind: PopupKind.Meter }, NO_POPUP],
    ["close of a popup that was replaced is ignored", meter, { type: PopupEventType.Close, kind: PopupKind.Help }, meter],
  ] as const)("%s", (_name, state, event, expected) => {
    expect(reducePopup(state as Popup, event as PopupEvent)).toEqual(expected as never);
  });

  test("the + menu's own state is open only while it is the popup", () => {
    expect(plusOf(plus("tools"))).toEqual({ kind: PlusKind.Open, sub: "tools" } as never);
    expect(plusOf(meter).kind).toBe(PlusKind.Closed);
  });
});

describe("composer banner", () => {
  const lost: Banner = { kind: BannerKind.EditLost };
  const failed: Banner = { kind: BannerKind.RenewFailed, message: "network down" };
  test.each([
    ["lost", NO_BANNER, { type: BannerEventType.Lost }, lost],
    ["a renew blip", NO_BANNER, { type: BannerEventType.RenewFailed, message: "network down" }, failed],
    ["a blip after a lost edit does not replace it", lost, { type: BannerEventType.RenewFailed, message: "x" }, lost],
    ["a good renew forgets the blip", failed, { type: BannerEventType.Renewed }, NO_BANNER],
    ["a good renew keeps a lost edit", lost, { type: BannerEventType.Renewed }, lost],
    ["cleared (a save, a cancel, a new edit) clears either", failed, { type: BannerEventType.Cleared }, NO_BANNER],
  ] as const)("%s", (_name, state, event, expected) => {
    expect(reduceBanner(state as Banner, event as BannerEvent)).toEqual(expected as never);
  });

  const problem = { title: "Command failed", message: "boom" };
  test.each([
    ["nothing", NO_BANNER, null, null],
    ["a command problem alone", NO_BANNER, problem, problem],
    ["a lost edit wins over a command problem", lost, problem, "Edit not saved"],
    ["a renew blip is not titled Edit not saved", failed, null, "Could not keep the edit open"],
    ["a command problem wins over a renew blip", failed, problem, problem],
  ] as const)("one alert: %s", (_name, banner, command, expected) => {
    const shown = visibleAlert(banner as Banner, command);
    expect(typeof expected === "string" ? shown?.title : shown).toEqual(expected as never);
  });
});
