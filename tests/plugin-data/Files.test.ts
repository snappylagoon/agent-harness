import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { AiErrorCode } from "@agent-harness/core";
import { dataOf, scopedTenant } from "@agent-harness/plugin-data";
import type { PluginScope } from "@agent-harness/plugin-data";
import type { Context } from "@agent-harness/kernel";
import type { IFileStore } from "@agent-harness/sessions/FileStores";
import { blobKey } from "@agent-harness/sessions/files/Layout";

// The file scope of a collection (docs/PLUGIN_DATA.md, "Files"): the metadata in plugin_files, the bytes in a local files seam.

const dir = mkdtempSync(join(tmpdir(), "plugin-files-"));
const hosts: IHost[] = [];
let opened = 0;
setDefaultTimeout(60_000);
afterAll(async () => {
  await Promise.all(hosts.map((host) => host.dispose()));
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    // a file the OS still holds
  }
});

const manifest = (file: Record<string, unknown> = {}) => ({
  name: "doc",
  scopes: ["user"],
  schema_version: 1,
  schema: { type: "object" },
  fields: { attachment: { type: "file" } },
  file,
});

async function open(options: Record<string, unknown> = {}, seam = true) {
  const n = (opened += 1);
  const host = await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/System" },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/${n}.db` } },
      ...(seam ? [{ id: "files", module: "@agent-harness/plugin-seams/Files", options: { kind: "local", directory: `${dir.replaceAll("\\", "/")}/blobs${n}` } }] : []),
      { id: "data", module: "@agent-harness/plugin-data/Data", options: { gcIntervalSeconds: 0, ...options } },
    ] as never,
    loops: { recovery: false },
  } as never);
  hosts.push(host);
  const ctx = host.kernel.root as unknown as Context;
  return { data: dataOf(ctx), store: (ctx.get("files") as { store: IFileStore } | undefined)?.store as IFileStore };
}

const code = async (work: Promise<unknown>): Promise<string | undefined> => {
  try {
    await work;
  } catch (error) {
    return (error as { code?: string }).code;
  }
  return undefined;
};

const user: PluginScope = { kind: "user", id: "u1" };
const bytes = (text: string) => new TextEncoder().encode(text);
const input = (text: string, mediaType = "text/plain") => ({ data: bytes(text), name: `${text}.txt`, mediaType });
const read = async (stream: ReadableStream<Uint8Array>) => await new Response(stream).text();

describe("plugin files", () => {
  test("put, get, dedupe and replace on a single field", async () => {
    const { data } = await open();
    const docs = await data.collection("p", manifest());
    await docs.create({}, { scope: user, id: "a" });
    await docs.create({}, { scope: user, id: "b" });
    const one = await docs.files.put("a", "attachment", user, input("one"));
    expect(one).toMatchObject({ bytes: 3, name: "one.txt" });
    expect(await read((await docs.files.get("a", "attachment", user))!.stream)).toBe("one");
    // the same bytes for another record: one blob, two rows
    await docs.files.put("b", "attachment", user, input("one"));
    // a second file on a single field replaces the metadata row
    await docs.files.put("a", "attachment", user, input("two"));
    expect((await docs.files.list("a", "attachment", user)).map((f) => f.name)).toEqual(["two.txt"]);
    expect(await docs.files.get("a", "other", user).catch((e) => e.code)).toBe(AiErrorCode.InvalidInput);
    expect(await code(docs.files.put("zzz", "attachment", user, input("x")))).toBe(AiErrorCode.InvalidInput);
  });

  test.each([
    ["a type outside mime_types", { mime_types: ["image/*"] }, "text/plain", "hello", AiErrorCode.FileUnsupported],
    ["a file over max_size", { max_size: 3 }, "text/plain", "hello", AiErrorCode.FileTooLarge],
    ["a file over the collection quota", {}, "text/plain", "hello world", AiErrorCode.PluginDataQuota],
  ])("refuses %s and writes nothing", async (_name, file, mediaType, text, expected) => {
    const { data } = await open({ maxFileBytes: 8 });
    const docs = await data.collection("p", manifest(file));
    await docs.create({}, { scope: user, id: "a" });
    expect(await code(docs.files.put("a", "attachment", user, input(text, mediaType)))).toBe(expected);
    expect(await docs.files.list("a", "attachment", user)).toEqual([]);
  });

  test("a call without a files seam is refused", async () => {
    const { data } = await open({}, false);
    const docs = await data.collection("p", manifest());
    await docs.create({}, { scope: user, id: "a" });
    expect(await code(docs.files.put("a", "attachment", user, input("x")))).toBe(AiErrorCode.InvalidInput);
  });

  test("the sweep deletes an unreferenced blob after the grace period and keeps a referenced one", async () => {
    const { data, store } = await open();
    const docs = await data.collection("p", manifest());
    for (const id of ["a", "b", "c"]) {
      await docs.create({}, { scope: user, id });
    }
    const shared = await docs.files.put("a", "attachment", user, input("shared"));
    await docs.files.put("b", "attachment", user, input("shared"));
    const lonely = await docs.files.put("c", "attachment", user, input("lonely"));
    const tenant = scopedTenant("default", "p", "doc");
    const has = async (sha: string) => (await store.head(tenant, blobKey(tenant, sha))) !== null;

    await docs.delete("a", { scope: user });
    await docs.files.delete("c", "attachment", user);
    expect(await data.sweepFiles({ graceSeconds: 3600 })).toBe(0); // too young
    expect(await has(lonely.sha256)).toBe(true);
    expect(await data.sweepFiles({ graceSeconds: 0 })).toBe(1);
    expect(await has(lonely.sha256)).toBe(false);
    expect(await has(shared.sha256)).toBe(true); // record b still names it
  });

  test("a presign token verifies, and an expired or forged one does not", async () => {
    const { data } = await open();
    const docs = await data.collection("p", manifest({ private: true }));
    await docs.create({}, { scope: user, id: "a" });
    const meta = await docs.files.put("a", "attachment", user, input("secret"));
    const live = (await docs.files.presign("a", "attachment", user, { expiresSeconds: 60 }))!;
    expect(live.url).toBeNull();
    expect(data.verifyPresign(live.token)).toMatchObject({ plugin: "p", collection: "doc", recordId: "a", field: "attachment", sha256: meta.sha256 });
    expect(data.verifyPresign(`${live.token}x`)).toBeNull();
    const brief = (await docs.files.presign("a", "attachment", user, { expiresSeconds: 0.01 }))!;
    await Bun.sleep(30);
    expect(data.verifyPresign(brief.token)).toBeNull();
  });
});
