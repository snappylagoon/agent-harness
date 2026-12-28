import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { BuiltinTool, FileWriteOp } from "@agent-harness/agent";
import { aiToolListOf } from "@agent-harness/agent/tools/Contract";
import { AiErrorCode, SelfEditCommandPurpose, SelfEditExecutionMode } from "@agent-harness/core";
import { selfEditCandidatePlugins } from "@agent-harness/host/selfedit/Runtime";
import { SelfEditExecution, SelfEditRunRole, selfEditCommandDigest } from "@agent-harness/sessions/selfedit/Process";
import { currentSelfEditTestProcess } from "../support/SelfEditProcessSupport";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "selfedit-execution-review-"));
  const repo = join(root, "repo"), storage = join(root, "storage"); mkdirSync(repo); mkdirSync(storage);
  const command = { purpose: SelfEditCommandPurpose.Gate, argv: ["bun", "-e", "require('node:fs').writeFileSync('marker','approved')"], timeoutMs: 5000 };
  const create = (options: { role?: SelfEditRunRole; candidatePlugins?: typeof selfEditCandidatePlugins | null } = {}) => {
    const role = options.role ?? SelfEditRunRole.Builder;
    const candidatePlugins = options.candidatePlugins === undefined ? selfEditCandidatePlugins : options.candidatePlugins;
    return new SelfEditExecution({ jobId: "fixture", attempt: 1, owner: currentSelfEditTestProcess(), receipt: { rootPath: repo, execution: { inheritEnvironment: false, allowedHostEnvironmentNames: ["PATH", "SystemRoot", "TEMP", "TMP"], bunArgs: ["--no-env-file"], dotenvLoaders: "disabled", provider: "fake", storagePath: join(storage, "candidate.db"), network: SelfEditExecutionMode.TrustedSameUser } }, role, commands: [command], ...(candidatePlugins === null ? {} : { candidatePlugins }), credentials: { safe: () => true, use: async (_names, action) => action({}) }, credentialNames: {}, signal: new AbortController().signal, validate: async () => {}, quarantine: () => {} });
  };
  return { root, repo, command, create };
}
test.each(["constructor_manifest", "pending_approval"] as const)("Windows command ownership detaches %s", async mutation => {
  if (process.platform !== "win32") return;
  const f = fixture(), original = { ...f.command, argv: [...f.command.argv] }, digest = selfEditCommandDigest(original);
  const executor = f.create(); executor.bind("fixture-session");
  let release!: () => void, entered!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; }), approved = new Promise<void>(resolve => { entered = resolve; });
  try {
    if (mutation === "constructor_manifest") f.command.argv[2] = "require('node:fs').writeFileSync('marker','unapproved')";
    const operation = executor.runGate(original, { authorize: async snapshot => { expect(selfEditCommandDigest(snapshot)).toBe(digest); entered(); await pending; }, errorCount: () => 0 });
    await approved;
    if (mutation === "pending_approval") original.argv[2] = "require('node:fs').writeFileSync('marker','unapproved')";
    release();
    expect((await operation).commandDigest).toBe(digest);
    expect(readFileSync(join(f.repo, "marker"), "utf8")).toBe("approved");
    if (mutation === "constructor_manifest") await expect(executor.runGate(f.command, { authorize: async () => { throw new Error("must not authorize changed scope"); }, errorCount: () => 0 })).rejects.toThrow("immutable");
  } finally { release(); await executor.aclose(); expect(executor.consumersStopped).toBe(true); rmSync(f.root, { recursive: true }); }
}, 20000);

const protectedCases = [".git/config", ".GiT/config", ".env", ".EnV", ".env.local", ".ENV.LoCaL"];
test.each([[BuiltinTool.FileRead, "read"], [BuiltinTool.FileWrite, FileWriteOp.Write], [BuiltinTool.FileWrite, FileWriteOp.Edit]] as const)("Windows %s op %s protects canonical and mixed-case metadata/env components", async (tool, op) => {
  if (process.platform !== "win32") return;
  const f = fixture(), executor = f.create(); executor.bind("fixture-session");
  const input = (path: string): Record<string, string | number | boolean> => tool === BuiltinTool.FileRead ? { op, path, offset: 0, max_characters: 128 }
    : op === FileWriteOp.Write ? { op, path, content: "changed", overwrite: true }
    : { op, path, old_text: "unchanged", new_text: "changed", replace_all: false };
  const invoke = (path: string) => executor.invoke({ tool, input: input(path), enabled: aiToolListOf([tool]), conversationId: "fixturesession", callId: path, deadline: null, caller: null });
  try {
    writeFileSync(join(f.repo, "plain.txt"), "unchanged");
    const safe = await invoke("plain.txt"); expect(safe.kind).toBe("completed"); if (tool === BuiltinTool.FileRead && safe.kind === "completed") expect(safe.output).toBe("unchanged");
    expect(readFileSync(join(f.repo, "plain.txt"), "utf8")).toBe(tool === BuiltinTool.FileRead ? "unchanged" : "changed");
    for (const path of protectedCases) {
      mkdirSync(dirname(join(f.repo, path)), { recursive: true }); writeFileSync(join(f.repo, path), "unchanged");
      const result = await invoke(path);
      expect(result.kind).toBe("failed");
      if (result.kind !== "failed") throw new Error("Protected path reached the file adapter");
      expect(result.error.code).toBe(AiErrorCode.SelfEditConflict); expect(result.error.message).toContain("Protected metadata and credential paths");
      expect(readFileSync(join(f.repo, path), "utf8")).toBe("unchanged");
    }
  } finally { await executor.aclose(); rmSync(f.root, { recursive: true }); }
});

test.each([".env", ".ENV", ".EnV.LoCaL", ".eNv.PRODUCTION"])("Windows implicit dotenv %s refuses constructor and native launch", async name => {
  if (process.platform !== "win32") return;
  const f = fixture(); let executor: SelfEditExecution | undefined;
  try {
    writeFileSync(join(f.repo, name), "SYNTHETIC=fixture"); expect(f.create).toThrow("dotenv");
    rmSync(join(f.repo, name)); executor = f.create(); executor.bind("fixture-session");
    writeFileSync(join(f.repo, name), "SYNTHETIC=fixture");
    await expect(executor.runGate(f.command, { authorize: async () => {}, errorCount: () => 0 })).rejects.toThrow("dotenv");
    expect(existsSync(join(f.repo, "marker"))).toBe(false); expect(executor.operationIntents).toHaveLength(0);
  } finally { await executor?.aclose(); rmSync(f.root, { recursive: true }); }
});

test("Windows builder writes the ordered storage and fake candidate plugin rows", async () => {
  if (process.platform !== "win32") return;
  const f = fixture(), executor = f.create();
  executor.bind("fixture-session");
  try {
    const storagePath = join(f.root, "storage", "candidate.db");
    const expected = JSON.stringify({ plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${storagePath}`, allowDowngrade: false } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: {} },
    ] });
    expect(readFileSync(join(f.root, "storage", "candidate-plugins.json"), "utf8")).toBe(expected);
  } finally { await executor.aclose(); rmSync(f.root, { recursive: true, force: true }); }
});

test("Windows reviewer needs no candidate plugin configuration and writes no candidate file", async () => {
  if (process.platform !== "win32") return;
  const f = fixture(), pluginFile = join(f.root, "storage", "candidate-plugins.json");
  let plain: SelfEditExecution | undefined, spy: SelfEditExecution | undefined, invoked = 0;
  try {
    plain = f.create({ role: SelfEditRunRole.Reviewer, candidatePlugins: null });
    expect(existsSync(pluginFile)).toBe(false);
    spy = f.create({ role: SelfEditRunRole.Reviewer, candidatePlugins: storagePath => { invoked++; return selfEditCandidatePlugins(storagePath); } });
    expect(invoked).toBe(0);
    expect(existsSync(pluginFile)).toBe(false);
  } finally { await plain?.aclose(); await spy?.aclose(); rmSync(f.root, { recursive: true, force: true }); }
});

test("Windows builder refuses missing host candidate injection without writing a file", async () => {
  if (process.platform !== "win32") return;
  const f = fixture();
  try {
    expect(() => f.create({ candidatePlugins: null })).toThrow("The host runtime did not inject self-edit candidate plugin configuration");
    expect(existsSync(join(f.root, "storage", "candidate-plugins.json"))).toBe(false);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});
