import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ANN, cleanup, startServer } from "./Support";

afterEach(cleanup);

test("deleting a session removes its app-private native harness state", async () => {
  const root = mkdtempSync(join(tmpdir(), "native-harness-state-"));
  try {
    const { host } = await startServer({ harnessSessionsDir: root });
    const { session } = await host.createSession({ caller: ANN });
    const state = join(root, session.id, "timeline", "codex");
    mkdirSync(state, { recursive: true });
    writeFileSync(join(state, "native-thread.jsonl"), "vendor-owned session state");
    expect(existsSync(join(state, "native-thread.jsonl"))).toBe(true);

    await host.deleteSession({ caller: ANN, sessionId: session.id });
    expect(existsSync(join(root, session.id))).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
