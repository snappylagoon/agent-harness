import { afterEach, expect, test } from "bun:test";
import { HookSound, NotificationKind } from "@agent-harness/protocol/NotificationKinds";
import { App } from "@agent-harness/app/App";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { cleanup, fireEvent, releaseDom, render, waitFor } from "./Dom";

releaseDom();
afterEach(cleanup);

test("the Session hooks page saves the approval sound separately from the question sound", async () => {
  const demo = createDemoBackend({ validate: true });
  window.location.hash = "#/settings?tab=session-hooks";
  const view = render(<App connection={{ mode: "demo", client: demo.client, label: "Demo", dispose: () => demo.client.close() }} />);
  const approval = await view.findByRole("combobox", { name: "Sound for Session requests approval" });
  fireEvent.change(approval, { target: { value: HookSound.Bell } });
  await waitFor(async () => {
    const { preferences } = await demo.client.notifications.settings.get({});
    expect(preferences[NotificationKind.ApprovalNeeded]?.[HookSound.Bell]).toBe(true);
    expect(preferences[NotificationKind.QuestionWaiting]?.[HookSound.Bell]).toBeUndefined();
  });
});
