import { afterEach, describe, expect, test } from "bun:test";

import { bootHarness } from "@agent-harness/kernel";
import type { IKernel } from "@agent-harness/kernel";
import { ExtractorsService, buildExtractors, liveExtractors } from "@agent-harness/plugin-seams/Extractors";
import { FileExtractors } from "@agent-harness/sessions/files/Extractor";

const kernels: IKernel[] = [];

async function boot(options?: Record<string, unknown>): Promise<IKernel> {
  const kernel = await bootHarness({
    plugins: options === undefined ? [] : [{ id: "extractors", module: "@agent-harness/plugin-seams/Extractors", options }],
  });
  kernels.push(kernel);
  return kernel;
}

afterEach(async () => {
  await Promise.all(kernels.splice(0).map((kernel) => kernel.dispose()));
});

describe("the extractors options", () => {
  test.each([
    ["the shipped set", { defaults: true }, "default", "application/pdf", true],
    ["the shipped set is the default of a row", {}, "default", "text/plain", true],
    ["an empty registry", { defaults: false }, "empty", "text/plain", false],
  ])("%s", (_name, row, kind, mediaType, found) => {
    const built = buildExtractors(row);
    expect([built.kind, built.registry.find(mediaType) !== undefined]).toEqual([kind, found]);
  });

  test("a registry that is already built is taken as it is, bare or wrapped", () => {
    const registry = new FileExtractors();
    expect(buildExtractors(registry)).toEqual({ registry, kind: "custom" });
    expect(buildExtractors({ registry }).registry).toBe(registry);
  });

  test("an unknown field is refused", () => {
    expect(() => buildExtractors({ defaults: true, extra: 1 } as never)).toThrow();
  });
});

describe("the extractors seam", () => {
  test("no row: none; a row mounts the shipped set, and removing it returns to none", async () => {
    expect(liveExtractors((await boot()).root)).toBeNull();
    const kernel = await boot({ defaults: true, limits: { timeoutMs: 1000 } });
    expect(liveExtractors(kernel.root)?.find("text/plain")?.name).toBe("text");
    expect((kernel.root.get("extractors") as ExtractorsService).kind).toBe("default");
    await kernel.unmount("extractors");
    expect(liveExtractors(kernel.root)).toBeNull();
  });
});
