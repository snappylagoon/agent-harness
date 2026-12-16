// The compiled app mounts the seams through the plugin loader, which copies option values (a class instance arrives as a plain object, without its prototype).
// Each seam the host mounts from a value the program gives must still hold a working one when the modules come from the compiled map.
import { afterAll, describe, expect, test } from "bun:test";
import { BUNDLED_MODULES } from "@agent-harness/api/Modules";
import { FileExtractors } from "@agent-harness/sessions/files/Extractor";
import { MemoryFileStore } from "@agent-harness/sessions/FileStores";
import { OwnerOnly } from "@agent-harness/sessions/Access";
import { SecretStore } from "@agent-harness/plugin-secrets";
import { startServer, cleanup } from "./Support";

afterAll(cleanup);
const seam = (run: Awaited<ReturnType<typeof startServer>>, name: string): any => (run.host as any).kernel.root.get(name);

describe("seams given as class instances, with the modules of the compiled map", () => {
  test("files: the store keeps its methods", async () => {
    const store = new MemoryFileStore();
    const run = await startServer({ modules: BUNDLED_MODULES, files: store } as any);
    expect(typeof seam(run, "files").store.put).toBe("function");
  }, 60000);
  test("extractors: a registry built by the program is kept as a registry", async () => {
    const registry = new FileExtractors();
    const run = await startServer({ modules: BUNDLED_MODULES, extractors: registry } as any);
    expect(seam(run, "extractors").registry).toBeInstanceOf(FileExtractors);
  }, 60000);
  test("secrets: the store keeps its methods", async () => {
    const run = await startServer({ modules: BUNDLED_MODULES, secrets: new SecretStore({ providers: [] } as any) } as any);
    expect(typeof seam(run, "secrets").store.resolve).toBe("function");
  }, 60000);
  test("access: the policy keeps its methods", async () => {
    const run = await startServer({ modules: BUNDLED_MODULES, access: new OwnerOnly() } as any);
    expect(typeof seam(run, "access").policy.canView).toBe("function");
  }, 60000);
  test("screen: the function is kept", async () => {
    const run = await startServer({ modules: BUNDLED_MODULES, screen: (text: string) => text } as any);
    expect(typeof seam(run, "screen").text).toBe("function");
  }, 60000);
  test("auth: an IAuth class instance keeps its methods", async () => {
    class A { authenticators() { return ["x"]; } async authenticate() { return { ok: false, code: "auth_invalid", message: "x" }; } }
    const run = await startServer({ modules: BUNDLED_MODULES, auth: new A() } as any);
    expect(typeof seam(run, "auth").auth.authenticate).toBe("function");
  }, 60000);
});

describe("a seam that does not mount", () => {
  test("is a host that does not open, with the plugin's error (it was a seam silently absent)", async () => {
    await expect(startServer({ modules: BUNDLED_MODULES, files: { kind: "bogus" } } as any)).rejects.toThrow(/`files` seam did not mount/);
  }, 60000);
});
