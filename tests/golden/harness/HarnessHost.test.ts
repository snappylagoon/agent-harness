import { describe, expect, spyOn, test } from "bun:test";

import { G20_MANIFEST } from "./Agents.golden.test";
import { G20B_MANIFEST } from "./SubAgentsRepo.golden.test";
import { JobGate, StaleError, bounded, libsqlUrl, staleLine, waitFor } from "./HarnessHost";
import { G21_MANIFEST } from "./Jobs.golden.test";

// The pure parts of the live helper, offline: the STALE waits, the job gate, the manifests of G20 and G21.

describe("the STALE waits", () => {
  test("a wait that does not end prints STALE: <step> and fails", async () => {
    const printed = spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await expect(bounded("never ends", 20, new Promise(() => undefined))).rejects.toBeInstanceOf(StaleError);
      await expect(waitFor("never true", () => undefined, 60, 10)).rejects.toThrow("STALE: never true");
      expect(printed.mock.calls.map((call) => call[0])).toEqual([staleLine("never ends"), staleLine("never true")]);
    } finally {
      printed.mockRestore();
    }
  });

  test("a wait that ends returns its value", async () => {
    expect(await bounded("quick", 1000, Promise.resolve(7))).toBe(7);
    let tries = 0;
    expect(await waitFor("third try", () => (++tries === 3 ? "ok" : undefined), 1000, 5)).toBe("ok");
  });
});

describe("the job gate", () => {
  test("the work ends with the released output", async () => {
    const gate = new JobGate();
    const work = gate.work(new AbortController().signal);
    gate.release("done");
    expect(await work).toBe("done");
    expect(gate.runs).toBe(1);
  });

  test("an abort ends the work and is remembered", async () => {
    const gate = new JobGate();
    const controller = new AbortController();
    const work = gate.work(controller.signal);
    controller.abort();
    await expect(work).rejects.toThrow("aborted");
    expect(gate.aborted).toBe(true);
  });
});

describe("the helper and the manifests", () => {
  test("the database URL uses forward slashes", () => {
    expect(libsqlUrl("C:\\tmp\\x")).toBe("libsql:C:/tmp/x/golden.db");
  });

  test.each([
    ["G20", G20_MANIFEST],
    ["G20b", G20B_MANIFEST],
    ["G21", G21_MANIFEST],
  ])("%s is a live test of the parallel lane", (id, manifest) => {
    expect(manifest).toMatchObject({ id, tier: "live", lane: "parallel" });
    expect(manifest.events.length).toBeGreaterThan(0);
  });
});
