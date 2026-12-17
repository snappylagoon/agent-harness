/** Deterministic generated-text and actual bare-delegate write benchmark; no providers or credentials. */
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AiAgent, AiPermissionMode, BuiltinTool, builtinTools } from "@agent-harness/agent";
import type { AiPermissionSettings } from "@agent-harness/agent";
import { answer, ScriptedGenerator, toolCall } from "../../tests/agent/EngineSupport";
import { permissionWordingTexts } from "../../tests/support/PermissionWording";

const started = performance.now();
const progress = (name: string): void => console.log(`[${((performance.now() - started) / 1000).toFixed(1)}s] ${name}`);
const texts = await permissionWordingTexts();
const textResults = Object.entries(texts).map(([id, text]) => ({
  id, sha256: createHash("sha256").update(text).digest("hex"),
  unconditionalAsk: /writes ask first|approves every call|asks the person first|commands that change things ask first/.test(text),
}));
progress("generated five permission-text fixtures");
const full = { mode: AiPermissionMode.Bypass };
const rows: { name: string; parent: AiPermissionSettings; child?: AiPermissionSettings; request?: AiPermissionSettings; expectedAsks: number; expectedWrite: boolean }[] = [
  { name: "full", parent: full, expectedAsks: 0, expectedWrite: true },
  { name: "manual", parent: { mode: AiPermissionMode.Manual }, expectedAsks: 1, expectedWrite: false },
  { name: "parent_cap", parent: { mode: AiPermissionMode.Manual }, child: full, expectedAsks: 1, expectedWrite: false },
  { name: "turn_narrowed", parent: full, request: { mode: AiPermissionMode.Manual }, expectedAsks: 1, expectedWrite: false },
  { name: "explicit_deny", parent: { ...full, deny: [BuiltinTool.FileWrite] }, child: full, expectedAsks: 0, expectedWrite: false },
];
const writes = [];
for (const row of rows) {
  const dir = mkdtempSync(join(tmpdir(), "permission-wording-bench-"));
  const runtime = builtinTools(dir, { tools: [BuiltinTool.FileWrite] });
  try {
    let asks = 0;
    const child = new AiAgent("child", {
      model: "test:m", client: new ScriptedGenerator(toolCall(BuiltinTool.FileWrite, { input: { op: "write", path: "out.txt", content: "written" } }), answer("done")),
      tools: runtime, settings: { permissions: row.child ?? {} },
    });
    const parent = new AiAgent("parent", {
      model: "test:m", client: new ScriptedGenerator(toolCall("child", { input: { task: "write" } }), answer("done")),
      settings: { permissions: row.parent }, approver: async () => { asks += 1; return false; },
      delegates: [{ name: "child", description: "write the disposable fixture", agent: child }],
    });
    await parent.request("write", { caller: { id: "fixture", kind: "user", name: null }, ...(row.request === undefined ? {} : { settings: { permissions: row.request } }) });
    const path = join(dir, "out.txt");
    const written = existsSync(path) && readFileSync(path, "utf8") === "written";
    writes.push({ name: row.name, asks, written, matches: asks === row.expectedAsks && written === row.expectedWrite });
    progress(`${row.name}: asks=${asks} written=${written}`);
  } finally {
    await runtime.aclose();
    rmSync(dir, { recursive: true, force: true });
  }
}
console.log(JSON.stringify({ kind: "synthetic_only", textResults, writes, elapsedMs: Math.round(performance.now() - started) }, null, 2));
