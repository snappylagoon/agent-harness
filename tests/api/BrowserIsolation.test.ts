import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join, basename, dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import { browserIsolationFixture } from "./BrowserIsolationFixture";

test("uncredentialed real REST requests never dispatch private methods or alter synthetic state", async () => {
  const root = mkdtempSync(join(tmpdir(), "browser-api-g1b-"));
  const fixture = await browserIsolationFixture(root);
  try {
    fixture.setPhase("hostile");
    for (const probe of fixture.probes) {
      const response = await fetch(fixture.running.url + probe.path, { method: probe.verb,
        headers: { Origin: "http://hostile.invalid", "Content-Type": probe.raw ? "text/plain" : "application/json" },
        ...(probe.body === undefined ? {} : { body: probe.raw ? String(probe.body) : JSON.stringify(probe.body) }) });
      expect({ method: probe.method, status: response.status }).toEqual({ method: probe.method, status: 401 });
    }
    expect(fixture.snapshot()).toMatchObject({ privilegedDispatches: 0, subscriptions: [], opens: 0, spawnedPtys: 1, typed: "" });
    fixture.assertNoSecrets(fixture.snapshot());
    fixture.setPhase("trusted_after");
    await fixture.checkPrivate();
  } finally {
    await fixture.close();
    expect(dirname(resolve(root))).toBe(resolve(tmpdir()));
    expect(basename(root).startsWith("browser-api-g1b-")).toBe(true);
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
