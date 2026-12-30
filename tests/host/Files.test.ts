import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { OwnerOnly } from "@agent-harness/sessions/Access";
import { LocalFileStore, S3FileStore } from "@agent-harness/sessions/FileStores";
import type { IFileStore } from "@agent-harness/sessions/FileStores";
import { minioServer, versionedMinioBucket } from "../db/MinIO";
import { newPrivateLocalRoot } from "../files/LocalPrivateRoot";


const ann = AiCallerSchema.parse({ id: "ann" });
const bob = AiCallerSchema.parse({ id: "bob" });
const dirs: string[] = [];
const hosts: IHost[] = [];
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const text = async (stream: ReadableStream<Uint8Array>): Promise<string> => await new Response(stream).text();

function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), "host-files-"));
  dirs.push(dir);
  return dir;
}

async function open(files: IFileStore | undefined, options: { readonly loop?: { readonly everySeconds?: number } | false } = {}): Promise<IHost> {
  const dir = folder();
  const host = await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/Manual", options: { start: "2031-05-06T07:08:09Z" } },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["hello"] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
    ] as never,
    agent: { model: "fake:scripted" },
    access: new OwnerOnly(),
    polling: { heartbeatSeconds: 5 },
    ...(files === undefined ? {} : { files }),
    loops: { files: options.loop ?? false, recovery: false },
  });
  hosts.push(host);
  return host;
}

const session = async (host: IHost, tenant: string, caller = ann): Promise<string> => (await host.createSession({ caller, tenant })).session.id;
const attach = (host: IHost, sessionId: string, data: string, name = "a.txt") => host.attach({ caller: ann, sessionId, name, mediaType: "text/plain", data: bytes(data) });

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
    }
  }
});

describe("files through the host (local store)", () => {
  const local = (): LocalFileStore => new LocalFileStore({ directory: newPrivateLocalRoot("host-local-", dir => dirs.push(dir)) });

  test("attach, list, read with a range, delete", async () => {
    const host = await open(local());
    const id = await session(host, "acme");
    const file = await attach(host, id, "0123456789");
    expect((await host.listFiles({ caller: ann, sessionId: id })).map((row) => row.id)).toEqual([file.id]);
    expect(await text((await host.readFile({ caller: ann, fileId: file.id })).stream)).toBe("0123456789");
    expect(await text((await host.readFile({ caller: ann, fileId: file.id, range: { start: 3, end: 6 } })).stream)).toBe("345");
    await host.deleteFile({ caller: ann, fileId: file.id });
    expect(await host.listFiles({ caller: ann, sessionId: id })).toEqual([]);
  });

  test("two sessions of one tenant share a blob: it stays after one delete and goes after both and a collection", async () => {
    const store = local();
    const host = await open(store);
    const [one, two] = [await session(host, "acme"), await session(host, "acme")];
    const [a, b] = [await attach(host, one, "same"), await attach(host, two, "same")];
    expect(b.storeKey).toBe(a.storeKey);
    await host.deleteFile({ caller: ann, fileId: a.id });
    expect(await host.collectFiles()).toMatchObject({ examined: 0 });
    expect(await store.head("acme", a.storeKey)).not.toBeNull();
    await host.deleteFile({ caller: ann, fileId: b.id });
    expect(await host.collectFiles()).toMatchObject({ released: 1, rowsPurged: 2 });
    expect(await store.head("acme", a.storeKey)).toBeNull();
  });

  test("deleting a session releases the blobs only it held", async () => {
    const store = local();
    const host = await open(store);
    const [one, two] = [await session(host, "acme"), await session(host, "acme")];
    const shared = await attach(host, one, "shared");
    await attach(host, two, "shared");
    const alone = await attach(host, one, "alone");
    await host.deleteSession({ caller: ann, sessionId: one });
    expect(await store.head("acme", alone.storeKey)).toBeNull();
    expect(await store.head("acme", shared.storeKey)).not.toBeNull();
  });

  test("another tenant's caller sees nothing and learns nothing", async () => {
    const host = await open(local());
    const id = await session(host, "acme");
    const file = await attach(host, id, "secret");
    await session(host, "other", bob);
    await expect(host.readFile({ caller: bob, fileId: file.id })).rejects.toMatchObject({ code: AiErrorCode.FileNotFound });
    await expect(host.readFile({ caller: bob, fileId: "no-such-file" })).rejects.toMatchObject({ code: AiErrorCode.FileNotFound });
    await expect(host.listFiles({ caller: bob, sessionId: id })).rejects.toMatchObject({ code: "session_not_found" });
  });

  test("the loop collects on its own, and the doctor shows the store and the loop", async () => {
    const store = local();
    const host = await open(store, { loop: { everySeconds: 0.02 } });
    const file = await attach(host, await session(host, "acme"), "gone soon");
    await host.deleteFile({ caller: ann, fileId: file.id });
    await host.start();
    expect(host.describe().loops).toEqual(["files"]);
    let present: unknown = true;
    for (let tries = 0; tries < 100 && present !== null; tries += 1) {
      await Bun.sleep(50);
      present = await store.head("acme", file.storeKey);
    }
    expect(present).toBeNull();
    expect((await host.doctor()).files).toMatchObject({ kind: "local", collectorEverySeconds: 0.02 });
  });

  test("with the loop off the doctor warns, and with no store there is no loop and attach is refused", async () => {
    const off = await open(local());
    await off.start();
    expect(off.describe().loops).toEqual([]);
    expect((await off.doctor()).warnings.join("\n")).toContain("loops.files is off");
    const none = await open(undefined, { loop: {} });
    await none.start();
    expect(none.describe().loops).toEqual([]);
    expect(await none.collectFiles()).toBeNull();
    await expect(attach(none, await session(none, "acme"), "x")).rejects.toMatchObject({ code: AiErrorCode.FilesNotConfigured });
  });
});

const server = await minioServer();
afterAll(async () => await server?.stop());

const versionedBucket = server === null ? null : await versionedMinioBucket(server);

describe.skipIf(server === null)("files through the host (s3 store)", () => {
  test.skipIf(versionedBucket === null)("attach, read, delete and physically release a versioned object", async () => {
    const store = new S3FileStore({
      bucket: versionedBucket!,
      endpoint: server!.endpoint,
      region: "us-east-1",
      accessKeyId: server!.accessKeyId,
      secretAccessKey: server!.secretAccessKey,
      prefix: "host/",
    });
    const host = await open(store);
    const file = await attach(host, await session(host, "acme"), "over s3");
    expect(await text((await host.readFile({ caller: ann, fileId: file.id, range: { start: 5 } })).stream)).toBe("s3");
    await host.deleteFile({ caller: ann, fileId: file.id });
    expect(await host.collectFiles()).toMatchObject({ released: 1 });
    expect(await store.head("acme", file.storeKey)).toBeNull();
  });

  test.skipIf(server === null || server.image === "external")("unversioned objects remain after their logical reference is deleted", async () => {
    const store = new S3FileStore({ ...server!, region: "us-east-1", prefix: "host-unversioned/" });
    const host = await open(store);
    const id = await session(host, "acme");
    const file = await attach(host, id, "unversioned retention");
    await host.deleteFile({ caller: ann, fileId: file.id });
    expect(await host.collectFiles()).toMatchObject({ released: 0, rowsPurged: 0 });
    expect(await host.listFiles({ caller: ann, sessionId: id })).toEqual([]);
    expect(await store.head("acme", file.storeKey)).toEqual({ bytes: bytes("unversioned retention").byteLength });
    expect(await text((await store.get("acme", file.storeKey))!)).toBe("unversioned retention");
  });
});
