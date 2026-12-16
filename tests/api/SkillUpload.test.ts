import { afterEach, describe, expect, test } from "bun:test";
import { HARNESS_PREFIX } from "@agent-harness/protocol";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { zipSync } from "fflate";

import { createClient, isAgentError } from "@agent-harness/client-sdk";

// Skills from a zip or a folder the app chose, through the real API program and the real client: the zip goes up as the raw body of `marketplace.upload`,
// is inspected, refused untrusted, imported, and then its skills are in `skills.list`. (docs/MARKETPLACE.md, "Skill repositories")

const ROOT = join(import.meta.dir, "..", "..");
const BIN = join(dirname(Bun.resolveSync("@agent-harness/api", ROOT)), "bin.ts");
const TOKEN = "agha_launch_0123456789abcdefghijklmnopqrstuvwxyzABCDEFG";
const children: ReturnType<typeof Bun.spawn>[] = [];
const dirs: string[] = [];

const enc = (text: string): Uint8Array => new TextEncoder().encode(text);
const skillMd = (name: string): string => `---\ndescription: The ${name} skill\n---\nDo ${name}.`;
const zipOf = (files: Record<string, string>): Uint8Array<ArrayBuffer> => new Uint8Array(zipSync(Object.fromEntries(Object.entries(files).map(([name, text]) => [name, enc(text)]))));

/** The plugins file of the program under test: with the `marketplace` and `bundles` rows, or without them. */
function plugins(withMarketplace = true): string {
  const dir = mkdtempSync(join(tmpdir(), "api-upload-"));
  dirs.push(dir);
  const slash = dir.replaceAll("\\", "/");
  writeFileSync(
    join(dir, "plugins.yaml"),
    `plugins:
  - { id: clock, module: "@agent-harness/plugin-clock/System" }
  - { id: storage, module: "@agent-harness/plugin-storage/Storage", options: { url: "libsql:${slash}/api.db" } }
  - { id: models, module: "@agent-harness/plugin-models/Inline" }
  - { id: fake, module: "@agent-harness/plugin-providers/Fake", options: { replies: ["hi"] } }
  - { id: own, module: "@agent-harness/plugin-harnesses/AgentHarness" }
  - { id: router, module: "@agent-harness/plugin-harnesses/Router" }
  - { id: skills, module: "@agent-harness/plugin-skills/Directory", options: { directory: "${slash}" } }
${withMarketplace ? `  - { id: marketplace, module: "@agent-harness/plugin-marketplace/Marketplace", options: { stateDir: "${slash}/plugins" } }
  - { id: bundles, module: "@agent-harness/plugin-marketplace/Bundles", options: { stateDir: "${slash}/plugins" } }
` : ""}`,
  );
  return join(dir, "plugins.yaml");
}

async function launch(pluginsFile: string): Promise<string> {
  const proc = Bun.spawn([process.execPath, BIN, "--plugins", pluginsFile, "--agent-model", "fake:scripted"], { cwd: ROOT, env: { ...process.env, AGENT_HARNESS_LAUNCH_TOKEN: TOKEN }, stdin: "pipe", stdout: "pipe", stderr: "ignore" });
  children.push(proc);
  const reader = (proc.stdout as ReadableStream<Uint8Array>).getReader();
  const until = Date.now() + 45_000;
  let text = "";
  while (!text.includes("\n")) {
    if (Date.now() > until) {
      throw new Error("STALE: the server printed no listening line");
    }
    const { done, value } = await reader.read();
    if (done) {
      throw new Error(`the server exited before it listened: ${text}`);
    }
    text += new TextDecoder().decode(value);
  }
  return (JSON.parse(text.split("\n")[0]!) as { url: string }).url;
}

afterEach(() => {
  for (const child of children.splice(0)) {
    child.kill();
  }
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // held by the OS for a moment: a temp folder
    }
  }
}, 30_000);

const code = async (promise: Promise<unknown>): Promise<string> => {
  try {
    await promise;
    return "none";
  } catch (error) {
    return isAgentError(error) ? error.code : String(error);
  }
};

describe("a zip uploaded to the API program", () => {
  test("is kept, inspected, refused until trusted, imported, and its skills are in use", async () => {
    const url = await launch(plugins());
    const client = createClient({ baseUrl: url, token: TOKEN });
    const zip = zipOf({ "team-skills-main/skills/deploy/SKILL.md": skillMd("deploy"), "team-skills-main/skills/deploy/scripts/run.sh": "echo deploy", "team-skills-main/skills/notes/SKILL.md": skillMd("notes") });

    const kept = await client.marketplace.upload({ name: "team-skills.zip" }, zip, { contentType: "application/zip" });
    expect(kept).toMatchObject({ name: "team-skills", bytes: zip.length });

    const found = await client.marketplace.inspect({ kind: "skills", ref: kept.ref });
    expect(found.skillNames.slice().sort()).toEqual(["deploy", "notes"]);
    expect(found.contents.scripts).toEqual(["src/skills/deploy/scripts/run.sh"]);

    expect(await code(client.marketplace.add({ kind: "skills", ref: kept.ref, trusted: false }))).toBe("marketplace_needs_trust");
    const done = await client.marketplace.add({ kind: "skills", ref: kept.ref, trusted: true });
    expect(done).toMatchObject({ name: "team-skills", changed: true });

    const state = await client.marketplace.list({});
    expect(state.imports.map((one) => [one.name, one.source, one.skills])).toEqual([["team-skills", "uploaded team-skills.zip", 2]]);
    const deadline = Date.now() + 15_000;
    let names: string[] = [];
    while (Date.now() < deadline) {
      names = (await client.skills.list({})).items.map((skill) => skill.name);
      if (names.includes("team-skills:deploy")) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(names).toEqual(expect.arrayContaining(["team-skills:deploy", "team-skills:notes"]));
  }, 90_000);

  test("bytes that are not a zip are refused at the upload", async () => {
    const client = createClient({ baseUrl: await launch(plugins()), token: TOKEN });
    expect(await code(client.marketplace.upload({ name: "x.zip" }, enc("not a zip at all"), { contentType: "application/zip" }))).toBe("marketplace_invalid");
  }, 90_000);

  test("a zip that leaves its folder is kept but refused when it is read, and nothing is imported", async () => {
    const client = createClient({ baseUrl: await launch(plugins()), token: TOKEN });
    const kept = await client.marketplace.upload({ name: "x.zip" }, zipOf({ "../evil/SKILL.md": skillMd("evil") }), { contentType: "application/zip" });
    expect(await code(client.marketplace.inspect({ kind: "skills", ref: kept.ref }))).toBe("marketplace_invalid");
    expect((await client.marketplace.list({})).imports).toEqual([]);
  }, 90_000);

  test("needs a token, and an engine with no marketplace says so", async () => {
    const url = await launch(plugins());
    expect((await fetch(`${url}${HARNESS_PREFIX}/marketplace/upload?name=x.zip`, { method: "POST", body: zipOf({ "a/SKILL.md": skillMd("a") }) })).status).toBe(401);
    const bare = createClient({ baseUrl: await launch(plugins(false)), token: TOKEN });
    expect(await code(bare.marketplace.upload({ name: "x.zip" }, zipOf({ "a/SKILL.md": skillMd("a") }), { contentType: "application/zip" }))).toBe("marketplace_not_configured");
  }, 120_000);
});
