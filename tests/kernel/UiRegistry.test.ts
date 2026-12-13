import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { bootHarness } from "@agent-harness/kernel";
import type { IKernel } from "@agent-harness/kernel";

// The `ui` registry and the `config/ui/` directory plugin (docs/specs/UI_SLOTS.md): entries are checked when registered, owned by the plugin
// row, removed with it, replaced when it is reloaded, and a manifest folder follows its files, keeping the last good version of a bad one.

const FIXTURE = join(import.meta.dir, "fixtures", "UiPlugin.ts");
const button = (label: string): Record<string, unknown> => ({ slot: "chat.turn.assistant.actions", order: 10, kind: "button", label, action: { type: "app", id: "open_search" } });
const link = { slot: "app.nav.item", order: 70, kind: "link", label: "Docs", url: "https://example.com" };

let kernel: IKernel | undefined;
const dirs: string[] = [];

afterEach(async () => {
  await kernel?.dispose();
  kernel = undefined;
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const ids = (): string[] => kernel!.root.ui.ids().sort();
const labels = (): string[] => kernel!.root.ui.list().map((row) => String(row.entry.manifest["label"])).sort();
async function until(check: () => boolean, what: string, ms = 6000): Promise<void> {
  const stop = Date.now() + ms;
  while (Date.now() < stop) {
    if (check()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  throw new Error(`STALE: ${what}`);
}

describe("the ui registry", () => {
  test("an entry is stored as <plugin row>/<id> and says whose it is", async () => {
    kernel = await bootHarness({ plugins: [{ id: "Acme.Tools", module: FIXTURE, options: { entries: { pin: button("Pin") } } }] as never });
    expect(ids()).toEqual(["acme-tools/pin"]);
    expect(kernel.snapshot().registries.ui).toEqual([{ id: "acme-tools/pin", owner: "Acme.Tools" }]);
  });

  test("a bad entry fails the plugin and names the id and every reason", async () => {
    kernel = await bootHarness({ plugins: [{ id: "acme", module: FIXTURE, options: { entries: { pin: { ...button("x"), slot: "composer.banner", icon: "skull" } } } }] as never });
    const failed = kernel.snapshot().plugins.find((plugin) => plugin.id === "acme");
    expect(failed?.status).toBe("failed");
    expect(failed?.error).toContain('ui entry "acme/pin" refused');
    expect(ids()).toEqual([]);
  });

  test("an unknown slot names the plugin and the slot and lists nearby ids", async () => {
    kernel = await bootHarness({ plugins: [{ id: "acme", module: FIXTURE, options: { entries: { pin: { ...button("x"), slot: "chat.turn.assistant.action" } } } }] as never });
    const error = kernel.snapshot().plugins.find((plugin) => plugin.id === "acme")?.error ?? "";
    expect(error).toContain('plugin "acme" names slot "chat.turn.assistant.action"');
    expect(error).toContain("chat.turn.assistant.actions");
  });

  test.each([
    ["the same priority", "", false],
    ["a different priority", ", priority: -1", true],
  ])("a second composer entry at %s: accepted is %p", async (_name, extra, accepted) => {
    const entry = (more: string): Record<string, unknown> => ({ slot: "chat.composer", order: 1, kind: "panel", title: "Mine", blocks: [{ kind: "markdown", text: "x" }], ...(more === "" ? {} : { priority: -1 }) });
    kernel = await bootHarness({
      plugins: [
        { id: "one", module: FIXTURE, options: { entries: { composer: entry("") } } },
        { id: "two", module: FIXTURE, options: { entries: { composer: entry(extra) } } },
      ] as never,
    });
    const two = kernel.snapshot().plugins.find((plugin) => plugin.id === "two");
    expect(two?.status === "failed").toBe(!accepted);
    if (!accepted) {
      expect(two?.error).toContain("one/composer");
      expect(two?.error).toContain("two/composer");
    }
  });

  test.each([
    ["a capital", "Pin"],
    ["a slash", "a/b"],
    ["a space", "a b"],
  ])("a local id with %s is refused", async (_name, id) => {
    kernel = await bootHarness({ plugins: [{ id: "acme", module: FIXTURE, options: { entries: { [id]: button("x") } } }] as never });
    expect(kernel.snapshot().plugins.find((plugin) => plugin.id === "acme")?.status).toBe("failed");
  });

  test("two plugins may use one local id", async () => {
    kernel = await bootHarness({
      plugins: [
        { id: "one", module: FIXTURE, options: { entries: { pin: button("One") } } },
        { id: "two", module: FIXTURE, options: { entries: { pin: button("Two") } } },
      ] as never,
    });
    expect(ids()).toEqual(["one/pin", "two/pin"]);
  });

  test("unmounting the plugin removes its entries and announces it", async () => {
    kernel = await bootHarness({ plugins: [{ id: "acme", module: FIXTURE, options: { entries: { pin: button("Pin"), docs: link } } }] as never });
    const changes: string[] = [];
    kernel.root.on("registry/changed", (change) => void (change.registry === "ui" && changes.push(`${change.kind}:${change.id}`)));
    await kernel.unmount("acme");
    expect(ids()).toEqual([]);
    expect(changes.sort()).toEqual(["removed:acme/docs", "removed:acme/pin"]);
  });

  test("a reload with new options replaces the plugin's entries and leaves the others alone", async () => {
    kernel = await bootHarness({
      plugins: [
        { id: "acme", module: FIXTURE, options: { entries: { pin: button("Pin") } } },
        { id: "other", module: FIXTURE, options: { entries: { keep: button("Keep") } } },
      ] as never,
    });
    expect(labels()).toEqual(["Keep", "Pin"]);
    await kernel.replace("acme", { options: { entries: { pin: button("Pin 2"), docs: link } } } as never);
    expect(ids()).toEqual(["acme/docs", "acme/pin", "other/keep"]);
    expect(labels()).toEqual(["Docs", "Keep", "Pin 2"]);
  });
});

describe("the ui directory", () => {
  const folder = (): string => {
    const dir = mkdtempSync(join(tmpdir(), "ui-dir-"));
    dirs.push(dir);
    return dir;
  };
  const write = (dir: string, name: string, content: unknown): void => writeFileSync(join(dir, name), typeof content === "string" ? content : JSON.stringify(content));
  async function boot(dir: string): Promise<string[]> {
    kernel = await bootHarness({ plugins: [{ id: "config-ui", module: "@agent-harness/plugin-ui/Directory", options: { directory: dir } }] as never });
    const refusals: string[] = [];
    (kernel.root as unknown as { on(name: string, listener: (refusal: { message: string }) => void): void }).on("ui/refused", (refusal) => void refusals.push(refusal.message));
    kernel.watch();
    return refusals;
  }

  test("a file of one object or of a list registers its entries under the row's id", async () => {
    const dir = folder();
    write(dir, "a.json", { id: "pin", ...button("Pin") });
    write(dir, "b.yaml", "- id: docs\n  slot: app.nav.item\n  order: 70\n  kind: link\n  label: Docs\n  url: https://example.com\n");
    await boot(dir);
    expect(ids()).toEqual(["config-ui/docs", "config-ui/pin"]);
  });

  test("a module entry is refused: modules belong to an installed UI plugin", async () => {
    const dir = folder();
    write(dir, "m.json", { id: "m", slot: "app.floating", order: 1, kind: "module", title: "M", entry: "module.js", requires: { contract: 5 } });
    await boot(dir);
    expect(ids()).toEqual([]);
    expect(kernel!.root.ui.refusals().map((refusal) => refusal.message).join()).toContain("module entries belong to an installed UI plugin");
  });

  test("an edit is followed, a bad edit is refused once and the last good entries keep serving, a fix follows", async () => {
    const dir = folder();
    write(dir, "a.json", { id: "pin", ...button("Pin") });
    const refusals = await boot(dir);
    write(dir, "a.json", { id: "pin", ...button("Pin 2") });
    await until(() => labels().join() === "Pin 2", "the edit is followed");

    write(dir, "a.json", { id: "pin", ...button("Bad"), icon: "skull" });
    await until(() => refusals.length === 1, "the bad edit is refused");
    expect(refusals[0]).toContain("a.json");
    expect(labels()).toEqual(["Pin 2"]);

    write(dir, "a.json", { id: "pin", ...button("Pin 3") });
    await until(() => labels().join() === "Pin 3", "the fix is followed");
  });

  test("a new file appears and a deleted file goes", async () => {
    const dir = folder();
    write(dir, "a.json", { id: "pin", ...button("Pin") });
    await boot(dir);
    write(dir, "b.json", { id: "docs", ...link });
    await until(() => ids().length === 2, "the new file appears");
    rmSync(join(dir, "a.json"));
    await until(() => ids().join() === "config-ui/docs", "the deleted file goes");
  });

  test.each([
    ["not JSON", "{ nope"],
    ["no id", JSON.stringify(button("x"))],
    ["an id used twice in a file", JSON.stringify([{ id: "x", ...button("x") }, { id: "x", ...button("y") }])],
    ["an invalid entry", JSON.stringify({ id: "x", ...button("x"), kind: "iframe" })],
  ])("a file with %s is refused and the others still load", async (_name, content) => {
    const dir = folder();
    write(dir, "a.json", content);
    write(dir, "z.json", { id: "ok", ...link });
    await boot(dir);
    expect(ids()).toEqual(["config-ui/ok"]);
  });

  test("an id used by two files belongs to the first by name", async () => {
    const dir = folder();
    write(dir, "a.json", { id: "pin", ...button("First") });
    write(dir, "b.json", { id: "pin", ...button("Second") });
    await boot(dir);
    expect(labels()).toEqual(["First"]);
  });

  test("create makes a missing folder and registers a file dropped in it", async () => {
    const dir = join(folder(), "ui");
    kernel = await bootHarness({ plugins: [{ id: "config-ui", module: "@agent-harness/plugin-ui/Directory", options: { directory: dir, create: true, watch: true } }] as never });
    expect(existsSync(dir)).toBe(true);
    write(dir, "a.json", { id: "pin", ...button("Pin") });
    await until(() => ids().join() === "config-ui/pin", "the dropped file is followed");
  });

  test("watch follows an edit while the kernel does not watch", async () => {
    const dir = folder();
    write(dir, "a.json", { id: "pin", ...button("Pin") });
    kernel = await bootHarness({ plugins: [{ id: "config-ui", module: "@agent-harness/plugin-ui/Directory", options: { directory: dir, watch: true } }] as never });
    write(dir, "a.json", { id: "pin", ...button("Pin 2") });
    await until(() => labels().join() === "Pin 2", "the edit is followed");
  });

  test("refusals are stored with the path and the message, and a fix removes them", async () => {
    const dir = folder();
    write(dir, "a.json", { id: "pin", ...button("Pin") });
    await boot(dir);
    expect(kernel!.root.ui.refusals()).toEqual([]);
    write(dir, "a.json", { id: "pin", ...button("Bad"), icon: "skull" });
    await until(() => kernel!.root.ui.refusals().length === 1, "the bad edit is stored");
    expect(kernel!.root.ui.refusals()[0]).toMatchObject({ owner: "config-ui", path: join(dir, "a.json") });
    expect(kernel!.root.ui.refusals()[0]!.message).toContain("a.json");
    write(dir, "a.json", { id: "pin", ...button("Pin 3") });
    await until(() => kernel!.root.ui.refusals().length === 0, "the fix clears it");
  });
});
