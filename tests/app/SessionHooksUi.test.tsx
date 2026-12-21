import { afterEach, expect, test } from "bun:test";
import { choosePopupOption, cleanup, fireEvent, releaseDom, render, waitFor } from "./Dom";
import { HookSound, NotificationKind, SESSION_HOOK_NOTICES, SOUND_WHEN_FOCUSED_CHANNEL } from "@agent-harness/protocol/NotificationKinds";
import { App } from "@agent-harness/app/App";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { eventHubOf } from "@agent-harness/app/features/events/EventHub";
import { clientIdOfWindow, NOTIFICATION_EVENTS } from "@agent-harness/app/features/notifications/Notifications";
import { setNative } from "@agent-harness/app/native/Native";


releaseDom();
afterEach(cleanup);

test("the Session hooks page saves the approval sound separately from the question sound", async () => {
  const demo = createDemoBackend({ validate: true });
  window.location.hash = "#/settings?tab=types";
  const view = render(<App connection={{ mode: "demo", client: demo.client, label: "Demo", dispose: () => demo.client.close() }} />);
  await view.findByRole("button", { name: "General", exact: true });
  fireEvent.click(view.getByRole("button", { name: "Hooks", exact: true }));
  await waitFor(() => expect(window.location.hash).toBe("#/settings?tab=types&view=hooks"));
  const approval = await view.findByRole("combobox", { name: "Sound for Session requests approval" });
  await choosePopupOption(approval, "Bell");
  await waitFor(async () => {
    const { preferences } = await demo.client.notifications.settings.get({});
    expect(preferences[NotificationKind.ApprovalNeeded]?.[HookSound.Bell]).toBe(true);
    expect(preferences[NotificationKind.QuestionWaiting]?.[HookSound.Bell]).toBeUndefined();
  });
});

test("the legacy Hooks link works for a non-operator and shows their personal preferences", async () => {
  const demo = createDemoBackend({ validate: true, operator: false });
  window.location.hash = "#/settings?tab=session-hooks";
  const view = render(<App connection={{ mode: "demo", client: demo.client, label: "Demo", dispose: () => demo.client.close() }} />);
  await view.findByRole("combobox", { name: "Sound for Session requests approval" });
  expect(view.queryByRole("button", { name: "Operations", exact: true })).toBeNull();
});

test("an imported clip is selected for both preview and notifications", async () => {
  const demo = createDemoBackend({ validate: true });
  const plays: unknown[] = [];
  const restore = setNative({
    notify: async () => undefined, openExternal: async () => undefined, openPath: async () => false, pickFiles: async () => [],
    hookAudio: {
      file: async () => null,
      importFile: async () => "my sound.wav",
      play: async (...args) => { plays.push(args); },
    },
  });
  try {
    window.location.hash = "#/settings?tab=types&view=hooks";
    const view = render(<App connection={{ mode: "demo", client: demo.client, label: "Demo", dispose: () => demo.client.close() }} />);
    fireEvent.click(await view.findByRole("button", { name: "Browse for a sound for Session requests approval" }));
    await waitFor(() => expect(view.getByRole("combobox", { name: "Sound for Session requests approval" }).querySelector("[data-slot=select-value]")?.textContent).toBe("my sound.wav"));
    const preview = view.getByRole("button", { name: "Preview sound for Session requests approval" }) as HTMLButtonElement;
    await waitFor(() => expect(preview.disabled).toBe(false));
    fireEvent.click(preview);
    await waitFor(() => expect(plays).toEqual([[NotificationKind.ApprovalNeeded, HookSound.Custom, true]]));
    eventHubOf(demo.client).publish({
      type: NOTIFICATION_EVENTS.created,
      data: { notification_id: "custom-hook-test", kind: NotificationKind.ApprovalNeeded, sound_client_id: clientIdOfWindow(), sound: HookSound.Custom },
    });
    await waitFor(() => expect(plays).toEqual([
      [NotificationKind.ApprovalNeeded, HookSound.Custom, true],
      [NotificationKind.ApprovalNeeded, HookSound.Custom, false],
    ]));
  } finally {
    cleanup();
    restore();
  }
});

test("play sounds while focused can be toggled globally or per hook", async () => {
  const demo = createDemoBackend({ validate: true });
  window.location.hash = "#/settings?tab=types&view=hooks";
  const view = render(<App connection={{ mode: "demo", client: demo.client, label: "Demo", dispose: () => demo.client.close() }} />);
  const globalSwitch = await view.findByRole("switch", { name: "Play sounds while focused" });
  fireEvent.click(globalSwitch);
  await waitFor(async () => {
    const { preferences } = await demo.client.notifications.settings.get({});
    for (const kind of SESSION_HOOK_NOTICES) {
      expect(preferences[kind]?.[SOUND_WHEN_FOCUSED_CHANNEL]).toBe(true);
    }
  });
  const turnFinishedSound = view.getByRole("combobox", { name: "Sound for Turn finished" });
  await choosePopupOption(turnFinishedSound, "Default");
  const perEventSwitch = view.getByRole("switch", { name: "Play sound when focused for Turn finished" });
  await waitFor(() => expect(perEventSwitch.getAttribute("aria-disabled")).not.toBe("true"));
  fireEvent.click(perEventSwitch);
  await waitFor(async () => {
    const { preferences } = await demo.client.notifications.settings.get({});
    expect(preferences[NotificationKind.TurnFinished]?.[SOUND_WHEN_FOCUSED_CHANNEL]).toBe(false);
    expect(preferences[NotificationKind.ApprovalNeeded]?.[SOUND_WHEN_FOCUSED_CHANNEL]).toBe(true);
  });
});