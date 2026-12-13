import { afterEach, describe, expect, test } from "bun:test";

import { bootHarness } from "@agent-harness/kernel";
import type { IKernel } from "@agent-harness/kernel";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { liveAccess } from "@agent-harness/plugin-seams/Access";
import { liveEmbedding } from "@agent-harness/plugin-seams/Embedding";
import { liveScreen } from "@agent-harness/plugin-seams/Screen";
import { liveTenant } from "@agent-harness/plugin-seams/Tenant";
import { liveTrace } from "@agent-harness/plugin-seams/TraceStore";
import { OwnerOnly } from "@agent-harness/sessions/Access";
import { newSession } from "@agent-harness/sessions/records/index";

class OpenView extends OwnerOnly {
  override canView(): boolean {
    return true;
  }
}

/** A session of `ownerId`. */
function everyoneSession(ownerId: string) {
  return newSession({ agentRef: "agent", sessionType: "chat", ownerId });
}

const SEAMS = "@agent-harness/plugin-seams";
const kernels: IKernel[] = [];

async function boot(...rows: { id: string; module: string; options?: Record<string, unknown> }[]): Promise<IKernel> {
  const kernel = await bootHarness({ plugins: rows.map((row) => ({ ...row, module: `${SEAMS}/${row.module}` })) });
  kernels.push(kernel);
  return kernel;
}

afterEach(async () => {
  await Promise.all(kernels.splice(0).map((kernel) => kernel.dispose()));
});

describe("the session-side seams", () => {
  test("with no row each one has its narrow default", async () => {
    const root = (await boot()).root;
    expect(liveEmbedding(root)()).toBeNull();
    expect(liveScreen(root)).toBeNull();
    expect(liveTrace(root)).toBeNull();
    expect(liveTenant(root)()).toBe("default");
    const owner = AiCallerSchema.parse({ id: "ana" });
    expect(liveAccess(root).canView(owner, everyoneSession("bob"))).toBe(false);
  });

  test("a row sets each one, followed live, and removing it returns to the default", async () => {
    const kernel = await boot(
      { id: "embedding", module: "Embedding", options: { model: "fake:embed", dimensions: 8 } },
      { id: "tenant", module: "Tenant", options: { tenant: "acme" } },
      { id: "screen", module: "Screen", options: { text: (text: string) => text.replaceAll("secret", "[hidden]") } },
      { id: "access", module: "Access", options: { policy: new OpenView() } },
    );
    const root = kernel.root;
    expect(liveEmbedding(root)()).toMatchObject({ model: "fake:embed", dimensions: 8 });
    expect(liveTenant(root)()).toBe("acme");
    expect(liveScreen(root)?.("a secret")).toBe("a [hidden]");
    expect(liveAccess(root).canView(AiCallerSchema.parse({ id: "ana" }), everyoneSession("bob"))).toBe(true);
    await kernel.unmount("access");
    await kernel.unmount("screen");
    expect(liveAccess(root).canView(AiCallerSchema.parse({ id: "ana" }), everyoneSession("bob"))).toBe(false);
    expect(liveScreen(root)).toBeNull();
  });
});
