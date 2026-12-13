import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { bootHarness } from "@agent-harness/kernel";
import type { IKernel } from "@agent-harness/kernel";

// The life of a plugin row in the kernel: its stored phase, one operation at a time per id, and the disposed kernel
// (docs/specs/investigations/STATE_MACHINE_REVIEW_KERNEL_STORAGE_PLUGINS.md, findings 14 and 15).

const project = mkdtempSync(join(tmpdir(), "kernel-lifecycle-"));
afterAll(() => rmSync(project, { recursive: true, force: true }));
const baseUrl = pathToFileURL(`${project}/`).href;

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** A builtin that counts how many of its applies are alive (apply, then dispose) and the most there were at once. */
function counting(applyMs = 0) {
  const seen = { live: 0, most: 0, applies: 0 };
  const plugin = {
    name: "counting",
    async apply(ctx: { effect(effect: () => () => void): unknown }): Promise<void> {
      seen.applies += 1;
      seen.live += 1;
      seen.most = Math.max(seen.most, seen.live);
      ctx.effect(() => () => {
        seen.live -= 1;
      });
      if (applyMs > 0) {
        await wait(applyMs);
      }
    },
  };
  return { seen, plugin };
}

async function boot(builtins: Record<string, unknown> = {}): Promise<IKernel> {
  return bootHarness({ plugins: [], baseUrl, builtins });
}

function statusOf(kernel: IKernel, id: string): string | undefined {
  return kernel.snapshot().plugins.find((plugin) => plugin.id === id)?.status;
}

describe("one operation at a time per plugin id", () => {
  test("unmount asked while the mount is still importing leaves nothing mounted", async () => {
    const { seen, plugin } = counting();
    const kernel = await boot({ counting: plugin });
    const mounting = kernel.mount({ id: "a", module: "cordis:counting" });
    const unmounting = kernel.unmount("a");
    await Promise.allSettled([mounting, unmounting]);
    expect(kernel.snapshot().plugins).toEqual([]);
    expect(seen.live).toBe(0);
    await kernel.dispose();
  });

  test("two replaces of one id run one after the other: never two instances alive", async () => {
    const { seen, plugin } = counting(15);
    const kernel = await boot({ counting: plugin });
    await kernel.mount({ id: "a", module: "cordis:counting" });
    const results = await Promise.allSettled([kernel.replace("a"), kernel.replace("a")]);
    expect(results.map((result) => result.status)).toEqual(["fulfilled", "fulfilled"]);
    expect(seen.most).toBe(1);
    expect(seen.live).toBe(1);
    expect(seen.applies).toBe(3);
    expect(statusOf(kernel, "a")).toBe("active");
    await kernel.dispose();
  });

  test("different ids do not wait for each other", async () => {
    const slow = counting(120);
    const quick = counting();
    const kernel = await boot({ slow: slow.plugin, quick: quick.plugin });
    const slowMount = kernel.mount({ id: "slow", module: "cordis:slow" });
    await kernel.mount({ id: "quick", module: "cordis:quick" });
    expect(statusOf(kernel, "quick")).toBe("active");
    expect(statusOf(kernel, "slow")).toBe("loading");
    await slowMount;
    await kernel.dispose();
  });
});

describe("a disposed kernel", () => {
  test("refuses every operation by name", async () => {
    const kernel = await boot({ counting: counting().plugin });
    await kernel.dispose();
    for (const attempt of [
      () => kernel.mount({ id: "a", module: "cordis:counting" }),
      () => kernel.unmount("a"),
      () => kernel.replace("a"),
      () => kernel.sync([{ id: "a", module: "cordis:counting" }]),
      () => kernel.reload("a"),
    ]) {
      await expect(attempt()).rejects.toThrow(/disposed/);
    }
    expect(() => kernel.watch()).toThrow(/disposed/);
    await kernel.dispose();
  });

  test("a queued plugins-file sync does not run after dispose", async () => {
    const { plugin } = counting(150);
    const file = join(project, "plugins.yaml");
    const write = (ids: string[]): void =>
      writeFileSync(file, ids.length === 0 ? "plugins: []\n" : `plugins:\n${ids.map((id) => `  - id: ${id}\n    module: cordis:counting\n`).join("")}`);
    write([]);
    const kernel = await boot({ counting: plugin });
    const syncs: (string | undefined)[] = [];
    kernel.watch({ config: file, debounceMs: 5, onConfigSync: (outcome) => syncs.push(outcome.error) });
    write(["one"]);
    await wait(60);
    write(["one", "two"]);
    await wait(30);
    await kernel.dispose();
    const seen = syncs.length;
    await wait(300);
    expect(syncs.length).toBe(seen);
    expect(kernel.snapshot().plugins.map((row) => row.id)).toEqual([]);
  });
});

describe("a file plugin through the reloader", () => {
  const source = (name: string, body: string): string => {
    const path = join(project, `${name}.ts`);
    writeFileSync(path, body);
    return path;
  };

  test("a swap that fails and cannot put the old code back ends lost, not loading", async () => {
    const key = `__w4_lost_${Date.now()}`;
    const path = source(
      "lost",
      `const g = globalThis as Record<string, number>;\nexport default { name: "lost", apply() { g["${key}"] = (g["${key}"] ?? 0) + 1; if (g["${key}"] > 1) throw new Error("boom " + g["${key}"]); } };\nexport const note = "one";\n`,
    );
    const kernel = await boot();
    await kernel.mount({ id: "lost", module: path });
    expect(statusOf(kernel, "lost")).toBe("active");
    writeFileSync(path, (await Bun.file(path).text()).replace('"one"', '"two"'));
    const result = await kernel.reload("lost");
    expect(result.status).toBe("rolled-back");
    const row = kernel.snapshot().plugins.find((plugin) => plugin.id === "lost");
    expect(row?.status).toBe("lost");
    expect(row?.error).toContain("failed to come back");
    await kernel.dispose();
  });

  test("while a swap runs the plugin reads swapping", async () => {
    const key = `__w4_swap_${Date.now()}`;
    const code = (note: string): string =>
      `const g = globalThis as Record<string, any>;\nexport default { name: "swap", async apply() { if (g["${key}"] !== undefined) await g["${key}"]; } };\nexport const note = "${note}";\n`;
    const path = source("swap", code("one"));
    const kernel = await boot();
    await kernel.mount({ id: "swap", module: path });
    let release: () => void = () => undefined;
    (globalThis as Record<string, unknown>)[key] = new Promise<void>((resolve) => {
      release = resolve;
    });
    writeFileSync(path, code("two"));
    const swapping = kernel.reload("swap");
    await wait(300);
    expect(statusOf(kernel, "swap")).toBe("swapping");
    release();
    await swapping;
    delete (globalThis as Record<string, unknown>)[key];
    expect(statusOf(kernel, "swap")).toBe("active");
    await kernel.dispose();
  });
});

describe("an enabled row whose plugin is gone", () => {
  test("is not reported disabled", async () => {
    const kernel = await boot({ counting: counting().plugin });
    await kernel.mount({ id: "a", module: "cordis:counting" });
    (kernel.root as unknown as { loader: { remove(id: string): void } }).loader.remove("a");
    expect(statusOf(kernel, "a")).not.toBe("disabled");
    expect(statusOf(kernel, "a")).toBe("lost");
    await kernel.dispose();
  });
});
