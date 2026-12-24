import { AsyncLocalStorage } from "node:async_hooks";
import { z } from "zod";

import { definePlugin, PluginCapability } from "@agent-harness/kernel";
import type { Context } from "@agent-harness/kernel";

import { liveAccess } from "@agent-harness/plugin-seams/Access";
import { liveFiles } from "@agent-harness/plugin-seams/Files";
import { inConversation, registerRuntime } from "@agent-harness/plugin-tools/Runtime";
import { type FileToolsInit, fileTools, turnUnitOf } from "@agent-harness/sessions";

export const FileToolOptionsSchema = z.strictObject({
  timeoutSeconds: z.number().gt(0).optional(),
  prefix: z.string().optional(),
});
export type FileToolOptions = z.input<typeof FileToolOptionsSchema>;

interface IStorageSeam {
  unitOfWork(label?: string): Promise<Awaited<ReturnType<FileToolsInit["open"]>>["uow"]>;
}

function storageOf(ctx: Context): IStorageSeam {
  const seam = (ctx.root as unknown as { storage?: Partial<IStorageSeam> }).storage;
  if (seam === undefined || typeof seam.unitOfWork !== "function") {
    throw new Error("tools-files reads the `storage` seam, and no storage plugin is mounted");
  }
  return seam as IStorageSeam;
}

export default definePlugin<FileToolOptions>({
  name: "tools-files",
  inject: ["tools"],
  capabilities: [PluginCapability.ContributeTools],
  async apply(ctx, options) {
    const given = FileToolOptionsSchema.parse(options);
    const calling = new AsyncLocalStorage<string | null | undefined>();
    const open: FileToolsInit["open"] = async () => {
      const turnUnit = turnUnitOf(calling.getStore());
      if (turnUnit !== undefined) {
        return { uow: turnUnit, release: async () => undefined };
      }
      const storage = storageOf(ctx);
      const uow = await storage.unitOfWork("files.open");
      return { uow, release: async () => await uow.commit() };
    };
    const runtimes = fileTools({
      open,
      files: () => liveFiles(ctx),
      policy: liveAccess(ctx),
      ...(given.timeoutSeconds === undefined ? {} : { timeoutSeconds: given.timeoutSeconds }),
    });
    for (const runtime of runtimes) {
      await registerRuntime(ctx, inConversation(runtime, calling), given.prefix);
    }
  },
});
