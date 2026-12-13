import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { cli } from "./Support";

// The real thing with nothing scripted: `--local` builds a host from a plugins file (the fake provider, a libSQL file, a file store),
// the API app's dispatcher answers for it, and the commands run through the SDK's local client. Only the methods the API app binds answer.

const dir = mkdtempSync(join(tmpdir(), "agha-local-"));
// libSQL keeps its file open until the process ends (Windows refuses to delete it), so a failed clean-up is not a failure
afterAll(() => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* the temp folder is cleaned by the OS */ } });
const slash = dir.replaceAll("\\", "/");
const plugins = join(dir, "plugins.yaml");
writeFileSync(
  plugins,
  `plugins:
  - { id: clock, module: "@agent-harness/plugin-clock/System" }
  - { id: storage, module: "@agent-harness/plugin-storage/Storage", options: { url: "libsql:${slash}/cli.db" } }
  - { id: models, module: "@agent-harness/plugin-models/Inline" }
  - { id: fake, module: "@agent-harness/plugin-providers/Fake", options: { replies: ["hello from the fake"], cycle: true } }
  - { id: own, module: "@agent-harness/plugin-harnesses/AgentHarness" }
  - { id: router, module: "@agent-harness/plugin-harnesses/Router" }
`,
);
const LOCAL = ["--local", "--plugins", plugins, "--agent-model", "fake:scripted", "--files", `${dir}/files`, "--json"];

describe("agha --local, in process, with the fake provider", () => {
  test("attach, files, whoami, config, doctor and explain answer from a real host", async () => {
    const notes = join(dir, "notes.txt");
    writeFileSync(notes, "the quarterly revenue grew by ten percent");

    const attached = await cli(["attach", notes, ...LOCAL], { real: true });
    expect(attached.err).not.toContain("error");
    expect(attached.code).toBe(0);
    const { sessionId, name, bytes } = JSON.parse(attached.out) as { sessionId: string; name: string; bytes: number };
    expect([name, bytes]).toEqual(["notes.txt", 41]);

    const listed = JSON.parse((await cli(["files", "ls", sessionId, ...LOCAL], { real: true })).out) as { items: { name: string }[] };
    expect(listed.items.map((f) => f.name)).toEqual(["notes.txt"]);

    const whoami = JSON.parse((await cli(["whoami", ...LOCAL], { real: true })).out) as { caller: { id: string }; server: string };
    expect(whoami).toMatchObject({ caller: { id: "cli" }, server: "in process (--local)" });

    const config = JSON.parse((await cli(["config", ...LOCAL], { real: true })).out) as { storage: string };
    expect(config.storage).toContain("libsql");

    const explained = JSON.parse((await cli(["explain", "agent.generation.text.model", ...LOCAL], { real: true })).out) as { key: string };
    expect(explained).toMatchObject({ key: "agent.generation.text.model" });
    const unknown = await cli(["explain", "agent.model", ...LOCAL], { real: true });
    expect([unknown.code, unknown.out, JSON.parse(unknown.err).error.code]).toEqual([7, "", "unknown_setting"]);

    const doctor = await cli(["doctor", ...LOCAL], { real: true });
    expect(JSON.parse(doctor.out)).toHaveProperty("seams");

    const search = await cli(["search", "revenue", "--mode", "keyword", ...LOCAL], { real: true });
    expect(search.code).toBe(0);
    expect(JSON.parse(search.out)).toHaveProperty("hits");
  }, 120_000);

  test("a missing plugins file is a usage error, and a session that is not there is exit 5", async () => {
    expect((await cli(["whoami", "--local"], { real: true })).code).toBe(2);
    const missing = await cli(["files", "ls", "no_such_session", ...LOCAL], { real: true });
    expect(missing.code).toBe(5);
    expect(readFileSync(plugins, "utf8")).toContain("fake");
    expect(statSync(plugins).isFile()).toBe(true);
  }, 120_000);
});
