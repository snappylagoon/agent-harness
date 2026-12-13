import { afterEach, describe, expect, test } from "bun:test";

import { bootHarness } from "@agent-harness/kernel";
import type { IKernel } from "@agent-harness/kernel";
import { FilesOptionsSchema, FilesService, buildFileStore, liveFiles } from "@agent-harness/plugin-seams/Files";
import type { IFileStore } from "@agent-harness/sessions/FileStores";

const kernels: IKernel[] = [];

async function boot(options?: Record<string, unknown>): Promise<IKernel> {
  const kernel = await bootHarness({
    plugins: options === undefined ? [] : [{ id: "files", module: "@agent-harness/plugin-seams/Files", options }],
  });
  kernels.push(kernel);
  return kernel;
}

afterEach(async () => {
  await Promise.all(kernels.splice(0).map((kernel) => kernel.dispose()));
});

describe("the files options", () => {
  test.each([
    ["local", { kind: "local", directory: "./data/files" }, "local"],
    ["s3 with a bucket only", { kind: "s3", bucket: "b" }, "s3"],
    ["s3 with everything", { kind: "s3", bucket: "b", endpoint: "http://x", region: "r", accessKeyId: "a", secretAccessKey: "s", prefix: "p/" }, "s3"],
    ["s3 with env names", { kind: "s3", bucket: "b", accessKeyIdEnv: "A", secretAccessKeyEnv: "S" }, "s3"],
    ["memory", { kind: "memory" }, "memory"],
  ])("%s builds its adapter", (_name, row, kind) => {
    expect(buildFileStore(row as never).store.kind).toBe(kind);
  });

  test.each([
    ["no kind", { directory: "x" }],
    ["an unknown kind", { kind: "ftp" }],
    ["local without a directory", { kind: "local" }],
    ["s3 without a bucket", { kind: "s3" }],
    ["a field of another kind", { kind: "memory", directory: "x" }],
    ["an unknown field", { kind: "local", directory: "x", extra: 1 }],
  ])("%s is refused", (_name, row) => {
    expect(FilesOptionsSchema.safeParse(row).success).toBe(false);
  });

  test.each([
    ["both set", { A: "key", S: "secret" }, []],
    ["one empty", { A: "key", S: "" }, ["S"]],
    ["both unset", {}, ["A", "S"]],
  ])("s3 credentials from env names: %s", (_name, env, missing) => {
    const built = buildFileStore({ kind: "s3", bucket: "b", accessKeyIdEnv: "A", secretAccessKeyEnv: "S" }, env);
    expect(built.missingEnv).toEqual(missing);
  });

  test("a store that is already built is taken as it is", () => {
    const store = { kind: "fake", put: async () => ({}) } as unknown as IFileStore;
    expect(buildFileStore(store).store).toBe(store);
  });
});

describe("the files seam", () => {
  test("no row: no store; a row mounts it, a remount follows, removing it returns to none", async () => {
    expect(liveFiles((await boot()).root)).toBeNull();
    const kernel = await boot({ kind: "memory" });
    expect(liveFiles(kernel.root)?.kind).toBe("memory");
    expect((kernel.root.get("files") as FilesService).kind).toBe("memory");
    await kernel.replace("files", { options: { kind: "local", directory: "./data/x" } });
    expect(liveFiles(kernel.root)?.kind).toBe("local");
    await kernel.unmount("files");
    expect(liveFiles(kernel.root)).toBeNull();
  });
});
