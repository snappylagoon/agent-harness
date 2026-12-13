import { goldenLabel } from "../support/Titles";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { META_PATH } from "@agent-harness/protocol";

import { unallowed } from "../../../scripts/Golden";
import { parseListening, spawnSidecar } from "../../../scripts/golden/SpawnSidecar";
import type { SpawnedSidecar } from "../../../scripts/golden/SpawnSidecar";

// G50 (tier app, free): the sidecar as the desktop shell starts it (the compiled exe when GOLDEN_SIDECAR_EXE is set,
// else the source entry with the same consumer plugin set), checked from the outside only.

const ROOT = join(import.meta.dir, "..", "..", "..");
const VERSION = (JSON.parse(readFileSync(join(ROOT, "apps", `${HARNESS_NAME}-api`, "package.json"), "utf8")) as { version: string }).version;

let sidecar: SpawnedSidecar;

beforeAll(async () => {
  sidecar = await spawnSidecar({ id: "G50" });
}, 60_000);

afterAll(async () => {
  await sidecar?.stop();
}, 30_000);

describe(goldenLabel("G50"), () => {
  test("prints a listening line whose port is the port of its url", () => {
    const listening = sidecar.stdoutLines().map(parseListening).find((line) => line !== undefined);
    expect(listening?.port).toBe(sidecar.port);
    expect(new URL(sidecar.url).port).toBe(String(sidecar.port));
  });

  test("answers /healthz without a token", async () => {
    expect((await fetch(`${sidecar.url}/healthz`)).status).toBe(200);
  });

  test("reports the package version on the meta route with the launch token", async () => {
    const { status, body } = await sidecar.fetchJson(META_PATH);
    expect(status).toBe(200);
    expect((body as { data: { server_version: string } }).data.server_version).toBe(VERSION);
  });

  test("writes nothing to stderr (no missing auth seam)", () => {
    expect(unallowed(sidecar.stderrLines(), [])).toEqual([]);
  });

  test("keeps the listening line in its log file", () => {
    const lines = readFileSync(sidecar.logFile, "utf8").split(/\r?\n/);
    expect(lines.some((line) => parseListening(line)?.port === sidecar.port)).toBe(true);
  });

  test("exits 0 when its standard input closes", async () => {
    const { exitCode } = await sidecar.stop();
    expect(exitCode).toBe(0);
  }, 30_000);
});
