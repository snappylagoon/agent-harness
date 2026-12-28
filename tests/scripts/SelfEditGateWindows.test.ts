import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SelfEditCommandPurpose, SelfEditExecutionMode } from "@agent-harness/core";
import { selfEditCandidatePlugins } from "@agent-harness/host/selfedit/Runtime";
import { SelfEditExecution, SelfEditRunRole, selfEditCommandDigest } from "@agent-harness/sessions/selfedit/Process";
import { currentSelfEditTestProcess } from "../support/SelfEditProcessSupport";

test.each(["success", "parent_denied", "candidate", "unsafe_output"] as const)("Windows shared gate owner enforces %s", async mode => {
  if (process.platform !== "win32") return;
  const root = mkdtempSync(join(tmpdir(), "selfedit-gate-"));
  const repo = join(root, "repo"), storage = join(root, "storage"); mkdirSync(repo); mkdirSync(storage);
  const canary = "SYNTHETIC_GATE_PRIVATE_VALUE";
  const command = { purpose: mode === "candidate" ? SelfEditCommandPurpose.Candidate : SelfEditCommandPurpose.Gate, argv: ["bun", "-e", `require('node:fs').writeFileSync('first-write',process.cwd());console.log(${JSON.stringify(mode === "unsafe_output" ? canary : "safe fixture output")})`], timeoutMs: 5000 };
  const controller = new AbortController(); let authorized = 0, reviewed = 0;
  const executor = new SelfEditExecution({ jobId: "fixture", attempt: 1, owner: currentSelfEditTestProcess(), receipt: { rootPath: repo, execution: { inheritEnvironment: false, allowedHostEnvironmentNames: ["PATH", "SystemRoot", "TEMP", "TMP"], bunArgs: ["--no-env-file"], dotenvLoaders: "disabled", provider: "fake", storagePath: join(storage, "candidate.db"), network: SelfEditExecutionMode.TrustedSameUser } }, role: SelfEditRunRole.Builder, commands: [command], candidatePlugins: selfEditCandidatePlugins, credentials: { safe: text => !text.includes(canary), use: async (names, action) => { expect(names).toHaveLength(0); return action({}); } }, credentialNames: {}, signal: controller.signal, validate: async () => {}, quarantine: () => controller.abort() });
  executor.bind("gate-owner-session");
  try {
    const operation = executor.runGate(command, { authorize: async () => { authorized++; if (mode === "parent_denied") throw new Error("Existing parent denied"); }, errorCount: output => { reviewed++; expect(output).not.toContain(canary); return 0; } });
    if (mode === "success") {
      const receipt = await operation;
      expect(receipt.commandDigest).toBe(selfEditCommandDigest(command)); expect(receipt.exitCode).toBe(0); expect(receipt.errorCount).toBe(0); expect(receipt.durationMs).toBeGreaterThanOrEqual(0);
      expect(JSON.parse(readFileSync(join(storage, "operations", `${receipt.receiptId}.command.json`), "utf8"))).toEqual(receipt);
      expect(readFileSync(join(repo, "first-write"), "utf8")).toBe(repo);
      expect(executor.operationReceipts[0]!.sessionId).toBe("gate-owner-session");
      expect(reviewed).toBe(1);
    } else {
      await expect(operation).rejects.toThrow();
      expect(reviewed).toBe(0);
      if (mode !== "unsafe_output") expect(existsSync(join(repo, "first-write"))).toBe(false);
    }
    expect(authorized).toBe(mode === "candidate" ? 0 : 1);
  } finally {
    await executor.aclose();
    expect(executor.consumersStopped).toBe(true);
    rmSync(root, { recursive: true });
  }
}, 20000);
