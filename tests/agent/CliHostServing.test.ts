import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";

import { AiAgent } from "@agent-harness/agent/Agent";
import { AiCliHost } from "@agent-harness/agent/harness/cli/Host";
import { AiSignalHarness } from "@agent-harness/agent/harness/Port";
import type { IAiHarnessServices } from "@agent-harness/agent/harness/Services";
import { aiHarnessEnd } from "@agent-harness/agent/harness/Signals";
import { AiTurnOutcome } from "@agent-harness/agent/records/Outcome";
import { startServing } from "@agent-harness/agent/tools/Serve";
import type { ServeOptions } from "@agent-harness/agent/tools/ServeContract";
import { ScriptedGenerator, answer } from "./EngineSupport";
import { servicesOf } from "./harnessSupport";

const naming = { server: "fixture", callIdKey: "fixture/callId", cliTool: (tool: string) => tool, plain: (tool: string) => tool };

test("direct CLI hosts require an explicit serving callback", async () => {
  const host = new AiCliHost(naming, { ...await servicesOf(), serveTools: null });
  await expect(host.open()).rejects.toThrow("host serveTools callback");
  await host.aclose();
});

test("a failed serving callback leaves the host available for retry", async () => {
  let attempts = 0;
  const failure = new Error("serving unavailable");
  const host = new AiCliHost(naming, { ...await servicesOf(), serveTools: options => {
    if (++attempts === 1) return Promise.reject(failure);
    return startServing(options);
  } });
  try {
    await expect(host.open()).rejects.toBe(failure);
    await host.open();
    expect(attempts).toBe(2);
  } finally {
    await host.aclose();
  }
});

test("CLI host forwards serving options and releases its real endpoint and config once", async () => {
  let supplied: ServeOptions | undefined;
  let stops = 0;
  const host = new AiCliHost(naming, { ...await servicesOf(), serveTools: async options => {
    supplied = options;
    const served = await startServing(options);
    return { endpoint: served.endpoint, stop: async () => { stops++; await served.stop(); } };
  } });
  const plan = await host.open();
  try {
    expect(supplied?.name).toBe(naming.server);
    expect(supplied?.callIdKey).toBe(naming.callIdKey);
    expect(supplied?.call).toBeFunction();
    expect(supplied?.toolApproval).toBeUndefined();
    expect(JSON.parse(await readFile(plan.config, "utf8")).mcpServers.fixture.url).toBe(plan.url);
    const response = await fetch(plan.url, { signal: AbortSignal.timeout(2_000) });
    expect(response.status).toBe(401);
  } finally {
    await host.aclose();
    await host.aclose();
  }
  expect(stops).toBe(1);
  expect(existsSync(plan.directory)).toBe(false);
  await expect(fetch(plan.url, { signal: AbortSignal.timeout(2_000) })).rejects.toBeDefined();
});

test("production agents supply the real server to external harnesses", async () => {
  let supplied: IAiHarnessServices["serveTools"];
  class ProbeHarness extends AiSignalHarness {
    override async *signals(_context: Parameters<AiSignalHarness["signals"]>[0], step: IAiHarnessServices) {
      supplied = step.serveTools;
      yield aiHarnessEnd(AiTurnOutcome.Completed);
    }
  }
  const agent = new AiAgent("fixture", { model: "test:m", client: new ScriptedGenerator(answer("unused")), harness: new ProbeHarness() });
  const response = await agent.request("hello");
  expect(response.status).toBe(AiTurnOutcome.Completed);
  expect(supplied).toBe(startServing);
});
