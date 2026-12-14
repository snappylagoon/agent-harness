import { expect, test } from "bun:test";
import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { BrowserControllerRequestWireSchema } from "@agent-harness/protocol/BrowserAutomation";

test("native Serde browser request fixture is accepted by the canonical protocol leaf", async () => {
  const packet = await Bun.file(new URL(`../../apps/${HARNESS_NAME}-app/src-tauri/src/browser/automation-request.fixture.json`, import.meta.url)).json();
  expect(BrowserControllerRequestWireSchema.parse(packet)).toEqual(packet);
});
