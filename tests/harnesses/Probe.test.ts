import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HarnessAvailability, HarnessId } from "@agent-harness/core";
import { HarnessProbe, NewerVersionPolicy, classifyVersion, descriptorOf, type HarnessDescriptor, type ProbeSpawn } from "@agent-harness/harnesses";

// Stub executables: a bun script per behaviour, behind a `.cmd` shim on Windows and a shell script elsewhere.
// Behaviour comes from a file `<name>.json` beside the stub: { version, versionExit, auth (exit code), sleep }.
const dir = mkdtempSync(join(tmpdir(), "h1-probe-"));
const isWin = process.platform === "win32";

function stub(name: string, spec: { version?: string; auth?: number; sleep?: boolean }): void {
  const script = join(dir, `${name}.stub.ts`);
  writeFileSync(
    script,
    `import { writeFileSync } from "node:fs";
const argv = process.argv.slice(2);
if (argv[0] === "--version") {
  if (${JSON.stringify(spec.sleep === true)}) await new Promise((r) => setTimeout(r, 30000));
  writeFileSync(${JSON.stringify(join(dir, `${name}.env.json`))}, JSON.stringify(Object.keys(process.env)));
  console.log(${JSON.stringify(spec.version ?? "1.0.0")});
  process.exit(0);
}
process.exit(${spec.auth ?? 0});
`,
  );
  const bun = process.execPath;
  if (isWin) {
    writeFileSync(join(dir, `${name}.cmd`), `@echo off\r\n"${bun}" "${script}" %*\r\n`);
  } else {
    const file = join(dir, name);
    writeFileSync(file, `#!/bin/sh\nexec "${bun}" "${script}" "$@"\n`);
    chmodSync(file, 0o755);
  }
}

beforeAll(() => {
  stub("claude", { version: "claude 2.1.3 (Claude Code)", auth: 0 });
  stub("codex", { version: "codex-cli 0.100.0" });
  stub("grok", { version: "grok 0.5.0" });
  stub("agy", { version: "agy 3.0.0", auth: 1 });
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const emptyDir = mkdtempSync(join(tmpdir(), "h1-empty-"));
afterAll(() => rmSync(emptyDir, { recursive: true, force: true }));

describe("HarnessProbe against stub executables", () => {
  test("a binary that is not on PATH is missing, with the install hint", async () => {
    const state = await new HarnessProbe({ path: emptyDir }).probe(HarnessId.ClaudeCode);
    expect(state).toMatchObject({ kind: HarnessAvailability.Missing, installHint: descriptorOf(HarnessId.ClaudeCode).installHint });
  });

  test("a version below the minimum is outdated", async () => {
    const state = await new HarnessProbe({ path: dir }).probe(HarnessId.Codex);
    expect(state).toMatchObject({ kind: HarnessAvailability.Outdated, found: "0.100.0", minimum: "0.161.0" });
  });

  test("a version above the recorded one is ready when newer versions are allowed", async () => {
    const state = await new HarnessProbe({ path: dir }).probe(HarnessId.Antigravity);
    // agy has no status command: auth exit code 1 is never asked, so it is ready
    expect(state).toMatchObject({ kind: HarnessAvailability.Ready, version: "3.0.0" });
  });

  test("a version above the recorded one is unsupported_version when the row says so", () => {
    const strict: HarnessDescriptor = { ...descriptorOf(HarnessId.Grok), newerVersion: NewerVersionPolicy.Unsupported, recordedVersion: "0.1.0" };
    expect(classifyVersion(strict, "grok 0.5.0")).toMatchObject({ kind: HarnessAvailability.UnsupportedVersion, found: "0.5.0", recorded: "0.1.0" });
  });

  test("a nonzero auth status exit is signed out; zero is ready", async () => {
    const probe = new HarnessProbe({ path: dir });
    expect(await probe.probe(HarnessId.ClaudeCode)).toMatchObject({ kind: HarnessAvailability.Ready, version: "2.1.3" });
    stub("claude", { version: "claude 2.1.3", auth: 1 });
    expect(await probe.probe(HarnessId.ClaudeCode)).toMatchObject({ kind: HarnessAvailability.SignedOut, version: "2.1.3" });
  });

  test("a probe that hangs is killed at the timeout", async () => {
    stub("grok", { sleep: true });
    const started = Date.now();
    const state = await new HarnessProbe({ path: dir, timeoutMs: 500 }).probe(HarnessId.Grok);
    expect(state.kind).toBe(HarnessAvailability.Missing);
    expect(Date.now() - started).toBeLessThan(10_000);
  }, 20_000);

  test("the child env has no API keys even when the parent has them", async () => {
    stub("claude", { version: "claude 2.1.3", auth: 0 });
    process.env.ANTHROPIC_API_KEY = "sk-test-anthropic";
    process.env.OPENAI_API_KEY = "sk-test-openai";
    try {
      await new HarnessProbe({ path: dir }).probe(HarnessId.ClaudeCode);
    } finally {
      delete process.env.ANTHROPIC_API_KEY;
      delete process.env.OPENAI_API_KEY;
    }
    const keys: string[] = JSON.parse(readFileSync(join(dir, "claude.env.json"), "utf8"));
    expect(keys).not.toContain("ANTHROPIC_API_KEY");
    expect(keys).not.toContain("OPENAI_API_KEY");
  });
});

describe("HarnessProbe ids and cache", () => {
  test("the id grows per call, the state is cached, and a stale result never overwrites a newer one", async () => {
    let release: () => void = () => {};
    const slow = new Promise<void>((r) => (release = r));
    let calls = 0;
    const spawn: ProbeSpawn = async () => {
      const n = ++calls;
      if (n === 1) {
        await slow; // the first probe answers last
        return { exitCode: 0, stdout: "claude 2.1.3", stderr: "", timedOut: false };
      }
      return { exitCode: 1, stdout: "claude 2.1.3", stderr: "", timedOut: false };
    };
    const probe = new HarnessProbe({ resolve: () => "x", spawn, path: "" });
    const first = probe.probe(HarnessId.ClaudeCode);
    // the second probe: version call (n=2) exits 1 -> missing
    const second = await probe.probe(HarnessId.ClaudeCode);
    expect(second).toMatchObject({ kind: HarnessAvailability.Missing, probeId: 2 });
    release();
    await first;
    expect(probe.state(HarnessId.ClaudeCode)).toBe(second);
  });
});
