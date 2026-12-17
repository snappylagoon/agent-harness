import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiCallerSchema, roughTextTokens } from "@agent-harness/core";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { referenceResolutions } from "@agent-harness/host/methods/Commands";
import { FILES } from "../support/FileTools";

// What a skill refers to, against the live registry (docs/TOOL_GROUPS.md): `skills.get` references, `skills.list` counts, `tools.get` used_by_skills,
// the registry revision, and the cache that recomputes only when the registry changes.

const ann = AiCallerSchema.parse({ id: "ann" });
const hosts: IHost[] = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // a file the OS still holds
    }
  }
});

const skillMd = (name: string, allowed: string, body: string): string => `---\nname: ${name}\ndescription: does ${name}\n${allowed === "" ? "" : `allowed-tools: ${allowed}\n`}---\n${body}\n`;

async function open(): Promise<IHost> {
  const dir = mkdtempSync(join(tmpdir(), "skill-refs-"));
  dirs.push(dir);
  const host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "builtin", module: "@agent-harness/plugin-tools/Builtin", options: { root: dir, tools: [...FILES] } },
      { id: "mine", module: "@agent-harness/plugin-skills/Authored", options: { directory: join(dir, "skills") } },
    ] as never,
    embedding: "none",
    loops: { embedding: false, files: false, recovery: false, turns: false } as never,
  });
  hosts.push(host);
  await host.putSkill({ name: "reader", skillMd: skillMd("reader", "read_file, no_such_tool", "Read it, then call write_file."), files: {} });
  await host.putSkill({ name: "plain", skillMd: skillMd("plain", "", "Nothing to name."), files: {} });
  return host;
}

describe("registry revision", () => {
  test("grows on register and on removal", async () => {
    const host = await open();
    const tools = host.kernel.root.tools;
    const before = tools.revision;
    const remove = tools.register("probe", { description: "p", inputSchema: {}, handler: () => "x" } as never, host.kernel.root);
    expect(tools.revision).toBeGreaterThan(before);
    const added = tools.revision;
    remove();
    expect(tools.revision).toBeGreaterThan(added);
  });
});

describe("skills.get and skills.list", () => {
  test("a skill's references: declared found and missing, detected found", async () => {
    const host = await open();
    const { references } = await host.getSkill("reader", { caller: ann });
    expect(references.tools.map(({ name, source, status }) => [name, source, status])).toEqual([
      ["read_file", "declared", "found"],
      ["no_such_tool", "declared", "missing"],
      ["write_file", "detected", "found"],
    ]);
    expect(references.mcp_servers).toEqual([]);
  });

  test("a skill and a tool carry an estimated token cost counted by the shared counter", async () => {
    const host = await open();
    const reader = (await host.listSkills({ caller: ann })).items.find((one) => one.name === "reader");
    expect(reader?.tokensMethod).toBe("estimate");
    expect(reader?.tokens.listing).toBeGreaterThan(0);
    expect(reader?.tokens).toEqual({ listing: reader?.tokens.listing as number, body: roughTextTokens((await host.getSkill("reader", { caller: ann })).body), files: 0 });
    const tool = (await host.listTools({ caller: ann })).items.find((one) => one.name === "read_file");
    expect(tool?.tokensMethod).toBe("estimate");
    expect(tool?.tokens).toBeGreaterThan(0);
  });

  test("the list counts the references and the broken ones", async () => {
    const host = await open();
    const items = (await host.listSkills({ caller: ann })).items;
    expect(items.find((one) => one.name === "reader")).toMatchObject({ referenceCount: 3, brokenCount: 1 });
    expect(items.find((one) => one.name === "plain")).toMatchObject({ referenceCount: 0, brokenCount: 0 });
  });

  test("a session that is not there is session_not_found", async () => {
    const host = await open();
    await expect(host.listSkills({ caller: ann, sessionId: "no-such-session" })).rejects.toMatchObject({ code: "session_not_found" });
  });
});

describe("tools.get", () => {
  test("names the skills that refer to the tool", async () => {
    const host = await open();
    expect((await host.getTool("read_file")).usedBySkills).toEqual(["reader"]);
    expect((await host.getTool("write_file")).usedBySkills).toEqual(["reader"]);
    expect((await host.getTool("list_files")).usedBySkills).toEqual([]);
  });
});

describe("the cache", () => {
  test("recomputes when the registry changes and not otherwise", async () => {
    const host = await open();
    await host.listSkills({ caller: ann });
    const first = referenceResolutions.count;
    await host.listSkills({ caller: ann });
    await host.getSkill("reader", { caller: ann });
    expect(referenceResolutions.count).toBe(first);
    host.kernel.root.tools.register("probe", { description: "p", inputSchema: {}, handler: () => "x" } as never, host.kernel.root);
    await host.listSkills({ caller: ann });
    expect(referenceResolutions.count).toBeGreaterThan(first);
  });
});
