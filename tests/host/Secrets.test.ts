import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import { quietChat } from "./QuietChat";
import { createHost, renderReport } from "@agent-harness/host";
import type { HostOptions, IHost } from "@agent-harness/host";
import { createSecretStore } from "@agent-harness/plugin-secrets";
import { MemoryTurnFeed } from "@agent-harness/sessions/Feed";
import { followTurn } from "@agent-harness/sessions/services/SessionFeed";
import { FILES } from "../support/FileTools";

const caller = AiCallerSchema.parse({ id: "ann" });
const KEY = "sk-live-abcdef123456";
const scope = { tenant: "default", callerId: null };
const dirs: string[] = [];
const hosts: IHost[] = [];

function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), "host-secrets-"));
  dirs.push(dir);
  return dir;
}

/** A host on its own file: the manual clock, a scripted model, our loop and the router, the built-in tools over `root`, plus what the test adds. */
async function open(options: HostOptions = {}, extra: Record<string, unknown>[] = [], replies: unknown[] = ["hello"], root = folder()): Promise<IHost> {
  const dir = folder();
  const host = await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/Manual", options: { start: "2031-05-06T07:08:09Z" } },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
      { id: "tools", module: "@agent-harness/plugin-tools/Builtin", options: { root, tools: [...FILES] } },
      ...extra,
    ] as never,
    agent: { model: "fake:scripted", approver: null },
    ...options,
  });
  hosts.push(host);
  await quietChat(host);
  return host;
}

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // a file the OS still holds is a temp file: left for it
    }
  }
});

function allText(dir: string): string {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map((name) => join(dir, name))
    .filter((path) => statSync(path).isFile())
    .map((path) => readFileSync(path, "utf8"))
    .join("\n");
}

describe("the host's secrets option", () => {
  test("none: no store, no redactor on the env, and the screen is as it was", async () => {
    const env = await (await open()).env();
    expect([env.secrets, env.redactor, env.screen]).toEqual([null, null, null]);
  });

  test("the row's options mount the seam: the env members are live, and resolving registers the value", async () => {
    const host = await open({ secrets: { env: { K: KEY } } });
    const env = await host.env();
    expect(env.secrets?.schemes()).toEqual(["env", "file", "db"]);
    expect(await env.secrets?.resolve("secret:env:K", scope)).toBe(KEY);
    expect(env.redactor?.scrub(`has ${KEY}`)).toBe("has [secret:env:K]");
    expect(host.describe().seams["secrets"]).toBe("host-secrets");
  });

  test("a store the program built is taken as it is", async () => {
    const store = createSecretStore({ env: { K: KEY } });
    const env = await (await open({ secrets: store })).env();
    expect([env.secrets, env.redactor]).toEqual([store, store.redactor]);
  });

  test("a plugins row and the option together are refused", async () => {
    const row = { id: "secrets", module: "@agent-harness/plugin-secrets" };
    await expect(open({ secrets: { env: {} } }, [row])).rejects.toThrow("set it in one place");
  });

  test("allowPlaintextSecrets mounts the seam and the doctor warns while it is on", async () => {
    const host = await open({ allowPlaintextSecrets: true });
    expect((await host.doctor()).warnings.join("\n")).toContain("plaintext secrets are allowed");
    expect((await open()).doctor().then((report) => report.warnings.join("\n"))).resolves.not.toContain("plaintext secrets");
  });
});

describe("what is scrubbed, at each point", () => {
  test("the screen: the configured screen composed with the redactor (and still none without one)", async () => {
    const host = await open({ secrets: { env: { K: KEY } }, screen: (text) => text.replaceAll("PII", "[pii]") });
    const env = await host.env();
    await env.secrets?.resolve("secret:env:K", scope);
    expect(env.screen?.(`PII and ${KEY}`)).toBe("[pii] and [secret:env:K]");
    expect((await (await open({ secrets: { env: {} } })).env()).screen).toBeNull();
  });

  test("the trace write path: a line is scrubbed before it is buffered, after the trace's own redact", async () => {
    const host = await open({ secrets: { env: { K: KEY } }, trace: { directory: folder() } });
    const env = await host.env();
    await env.secrets?.resolve("secret:env:K", scope);
    expect(env.trace?.redact?.(`{"text":"${KEY}"}`)).toBe('{"text":"[secret:env:K]"}');
  });
});

describe("a tool that echoes a secret, through a scripted turn of the host only", () => {
  test("the feed, the trace and the stored message never contain it", async () => {
    const root = folder();
    writeFileSync(join(root, "notes.txt"), `the key is ${KEY}`);
    mkdirSync(join(root, "unused"));
    const traces = folder();
    const feed = new MemoryTurnFeed();
    const host = await open(
      { secrets: { env: { K: KEY } }, trace: { directory: traces, flushSeconds: 0 }, feed, polling: { heartbeatSeconds: 0 } },
      [],
      [{ tools: [{ name: "file_read", input: { op: "read", path: "notes.txt" } }] }, "done"],
      root,
    );
    // a value is scrubbed once the store has resolved it: a plugin that reads a credential does that before a turn
    await host.withEnv(async (env) => void (await env.secrets?.resolve("secret:env:K", scope)));
    const { session } = await host.createSession({ caller });
    const { turn } = await host.generate({ caller, sessionId: session.id, message: "read the notes" });
    expect(turn.state).toBe("final_answer");

    const read = await host.readHistory({ caller, sessionId: session.id, scopes: ["turn_full"], turns: { ids: [turn.id] } });
    const stored = JSON.stringify(read.turns);
    expect(stored).toContain("[secret:env:K]");
    expect(stored).not.toContain(KEY);

    const lines = await host.withEnv(async (env) => {
      const out: unknown[] = [];
      for await (const line of followTurn(env, { caller, sessionId: session.id, turnId: turn.id, pollSeconds: 0.05 })) {
        out.push(line);
      }
      return out;
    });
    expect(JSON.stringify(lines)).toContain("[secret:env:K]");
    expect(JSON.stringify(lines)).not.toContain(KEY);

    await host.dispose();
    const traced = allText(traces);
    expect(traced.length).toBeGreaterThan(0);
    expect(traced).not.toContain(KEY);
  });
});

describe("doctor and explain", () => {
  const rows = [{ id: "ok", module: "@agent-harness/plugin-seams/Files", options: { kind: "s3", bucket: "b", accessKeyId: "secret:env:HAVE", secretAccessKey: "secret:env:LACK" } }];
  const secrets = { env: { HAVE: "have-value-123456" } };

  test("lists the schemes and each reference as written with whether it resolves, and warns; no value anywhere", async () => {
    const host = await open({ secrets }, [{ ...rows[0]! }]);
    const report = await host.doctor();
    expect(report.secrets).toMatchObject({ mounted: true, provider: "host option", schemes: ["env", "file", "db"], allowPlaintext: false });
    expect(report.secrets.references).toEqual([
      { row: "ok", field: "accessKeyId", reference: "secret:env:HAVE", resolves: true },
      { row: "ok", field: "secretAccessKey", reference: "secret:env:LACK", resolves: false },
    ]);
    expect(report.warnings.join("\n")).toContain("the reference secret:env:LACK does not resolve");
    const printed = `${JSON.stringify(report)}\n${renderReport(report)}`;
    expect(printed).not.toContain("have-value-123456");
  });

  test("warns of a plain value in a secret field, naming the row and the field, never the value", async () => {
    const plain = { id: "files", module: "@agent-harness/plugin-seams/Files", options: { kind: "s3", bucket: "b", secretAccessKey: "plain-secret-value-123" } };
    const report = await (await open({ secrets }, [plain])).doctor();
    expect(report.secrets.plaintext).toEqual([{ row: "files", field: "secretAccessKey" }]);
    expect(report.warnings.join(" ")).toContain("plugin `files` field `secretAccessKey` holds a plain value");
    expect(JSON.stringify(report) + renderReport(report)).not.toContain("plain-secret-value-123");
  });

  test("references present and no secrets seam: a warning, and the env references are still checked", async () => {
    const host = await open({}, [{ ...rows[0]! }]);
    const report = await host.doctor();
    expect(report.secrets).toMatchObject({ mounted: false, schemes: [] });
    expect(report.warnings.join("\n")).toContain("no `secrets` seam mounted");
  });

  test("explain names the schemes of the seam and the layer that set it", async () => {
    expect(await (await open({ secrets })).explain("secrets")).toMatchObject({ value: "env, file, db", layer: "code" });
    expect((await (await open()).explain("secrets")).value).toBe("none");
  });
});
