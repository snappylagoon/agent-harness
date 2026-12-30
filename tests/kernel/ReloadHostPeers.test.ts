import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Context, Service, createRuntime } from "@snappylagoon/core";
import { bootHarness } from "@agent-harness/kernel";

const project = mkdtempSync(join(tmpdir(), "reload-host-peers-"));
afterAll(() => rmSync(project, { recursive: true, force: true }));

function packageAt(parent: string, name: string, exports: Record<string, string>, code: string): void {
  const dir = join(parent, "node_modules", name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name, version: "0.0.0-test", type: "module", exports }));
  writeFileSync(join(dir, "index.js"), code);
}

const source = (version: string): string => `
import { Context, Service } from "@snappylagoon/core";
import { Context as SubContext } from "@snappylagoon/core/cordis";
import { runLifecycle } from "@snappylagoon/core/lifecycle";
import { Context as PeerContext } from "@deepseek-ai/cordis";
import { Context as AuthorContext } from "@agent-harness/kernel/Authoring";
import { tag } from "plugin-local";
class Probe extends Service {
  constructor(ctx) {
    super(ctx, "reloadPeerProbe");
    this.version = ${JSON.stringify(version)};
    this.constructors = [Context, SubContext, PeerContext, AuthorContext];
    this.portable = typeof runLifecycle;
    this.tag = tag;
  }
}
export default { name: "reload-peer-probe", apply(ctx) { new Probe(ctx); } };
`;

describe("a packaged plugin outside the host dependency tree", () => {
  for (const peers of ["absent", "conflicting"] as const) {
    test(`mount and reload use host peers when plugin peers are ${peers}`, async () => {
      const folder = join(project, peers);
      const plugin = join(folder, "node_modules", "isolated-plugin");
      mkdirSync(plugin, { recursive: true });
      writeFileSync(join(plugin, "package.json"), JSON.stringify({ name: "isolated-plugin", type: "module", exports: "./index.js" }));
      packageAt(folder, "plugin-local", { ".": "./index.js" }, 'export const tag = "plugin-owned";');
      if (peers === "conflicting") {
        const poison = 'throw new Error("a plugin-local host peer was selected");';
        packageAt(folder, "@snappylagoon/core", { ".": "./index.js", "./cordis": "./index.js", "./lifecycle": "./index.js" }, poison);
        packageAt(folder, "@deepseek-ai/cordis", { ".": "./index.js" }, poison);
        packageAt(folder, "@agent-harness/kernel", { "./Authoring": "./index.js" }, poison);
      }
      const entry = join(plugin, "index.js");
      writeFileSync(entry, source("one"));
      const runtime = createRuntime();
      const kernel = await bootHarness({
        runtime, plugins: [{ id: "isolated", module: entry }],
        baseUrl: pathToFileURL(`${folder}/`).href,
        reload: { cacheDir: join(folder, "cache"), external: ["plugin-local"] },
      });
      try {
        expect(kernel.snapshot().plugins[0]?.status).toBe("active");
        const first = runtime.context.get("reloadPeerProbe");
        expect(first).toBeInstanceOf(Service);
        expect(first.version).toBe("one");
        for (const constructor of first.constructors) expect(constructor).toBe(Context);
        expect(first.portable).toBe("function");
        expect(first.tag).toBe("plugin-owned");
        writeFileSync(entry, source("two"));
        expect((await kernel.reload("isolated")).status).toBe("applied");
        const second = runtime.context.get("reloadPeerProbe");
        expect(second).not.toBe(first);
        expect(second).toBeInstanceOf(Service);
        expect(second.version).toBe("two");
        for (const constructor of second.constructors) expect(constructor).toBe(Context);
        expect(second.tag).toBe("plugin-owned");
        await kernel.dispose();
        expect(runtime.context.get("reloadPeerProbe")).toBeUndefined();
      } finally {
        await kernel.dispose();
        await runtime.dispose();
      }
    }, 60_000);
  }
});
