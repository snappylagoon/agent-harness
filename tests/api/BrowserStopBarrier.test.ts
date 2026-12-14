import { DeploymentAdmission } from "@agent-harness/api/DeploymentAdmission";
import { expect, test } from "bun:test";
import { startApiServer } from "@agent-harness/api";
import type { IHost } from "@agent-harness/host";
import { BrowserControllerPrivatePath } from "@agent-harness/protocol/BrowserAutomation";

test("failed native cleanup retains the server and Host until an explicit successful retry", async () => {
  let nativeClosed = false, disposed = 0;
  const host = { tenant: "default", start: async () => {}, dispose: async () => { disposed++; } } as unknown as IHost;
  const admission = new DeploymentAdmission("cleanup-fixture", 1);
  const server = await startApiServer({ host, deploymentAdmission: admission, browserController: {
    prepareStop: async () => { if (!nativeClosed) throw new Error("cleanup_unconfirmed"); },
    closeInputs: async () => {},
    handle: async request => new URL(request.url).pathname === BrowserControllerPrivatePath.PageRelease ? new Response(null, { status: 204 }) : null,
  } });
  try {
    await expect(server.stop()).rejects.toThrow("cleanup_unconfirmed");
    expect(disposed).toBe(0);
    // Transport remains reachable for the capability bridge's independently authenticated cleanup.
    expect((await fetch(server.url + BrowserControllerPrivatePath.PageRelease, { method: "POST" })).status).toBe(204);
    expect(admission.permits("sessions.create")).toBe(false);
  } finally { nativeClosed = true; await server.stop(); }
  expect(disposed).toBe(1);
});
