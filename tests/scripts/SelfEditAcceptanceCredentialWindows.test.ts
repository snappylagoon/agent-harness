import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test.skipIf(process.platform !== "win32").each([
  ["transfer", "CANARY_TRANSFERRED_ONCE WRONG_ROLE_STALE_BIRTH_SCOPE_REPLAY_REFUSED"],
  ["cancel", "CANCEL_TIMEOUT_REFUSED"],
  ["timeout", "CANCEL_TIMEOUT_REFUSED"],
  ["trailing", "TRAILING_WRONG_IMAGE_REFUSED"],
  ["wrong_image", "TRAILING_WRONG_IMAGE_REFUSED"],
  ["owner_exit", "OWNER_EXIT_REFUSED"],
] as const)("%s: actual private publisher enforces one-shot synthetic credential custody", (scenario, result) => {
  const root = mkdtempSync(join(tmpdir(), "acceptance-credential-"));
  try {
    const program = join(root, "credential-probe.exe");
    const built = Bun.spawnSync(["rustc", "--edition", "2021", "tests/scripts/fixtures/AcceptanceCredentialProbe.rs", "-o", program], { timeout: 20000, windowsHide: true });
    if (built.exitCode !== 0) throw new Error("synthetic credential probe compilation refused");
    const run = Bun.spawnSync([program, scenario], { env: {}, timeout: 12000, windowsHide: true });
    expect(run.stderr.toString()).toBe("");
    expect(run.exitCode).toBe(0);
    expect(run.stdout.toString().trim()).toBe(result);
    // Neither raw nor hex-encoded synthetic bytes may escape the private transport.
    for (const output of [run.stdout, run.stderr]) {
      expect(output.includes(Buffer.from("SYNTHETIC-only-Canary"))).toBe(false);
      expect(output.includes(Buffer.from(Buffer.from("SYNTHETIC-only-Canary").toString("hex")))).toBe(false);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);
