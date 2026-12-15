import { AsyncLocalStorage } from "node:async_hooks";
import { z } from "zod";

import { definePlugin } from "@agent-harness/kernel";
import type { Context } from "@agent-harness/kernel";

import { liveAccess } from "@agent-harness/plugin-seams/Access";
import { liveFiles } from "@agent-harness/plugin-seams/Files";
import { inConversation, registerRuntime } from "@agent-harness/plugin-tools/Runtime";
import { type FileToolsInit, fileTools, turnUnitOf } from "@agent-harness/sessions";

/**
 * What a plugins file says to mount the two file tools (`file_list`, `file_read`): the files attached to the session a tool call
 * runs in. The session is the call's own and the person is its caller; both go through the same services as `host.listFiles` and
 * `host.readFile`, so visibility and tenant bounds are the same. The file store is the `files` seam's, read at each call (none
 * mounted: a call is refused `files_not_configured`).
 *
 *     - id: file-tools
 *       module: ./packages/plugin-tools/src/Files.ts
 */
export const FileToolOptionsSchema = z.strictObject({
  /** How long a tool waits for its answer, in seconds (10 by default). */
  timeoutSeconds: z.number().gt(0).optional(),
  /** Put before each tool's registry id (`file_list` ...). */
  prefix: z.string().optional(),
});
export type FileToolOptions = z.input<typeof FileToolOptionsSchema>;

/** The storage seam as this plugin uses it: a unit of work, and whether each unit has a connection of its own. */
interface IStorageSeam {
  unitOfWork(): Promise<Awaited<ReturnType<FileToolsInit["open"]>>["uow"]>;
  readonly capabilities?: { readonly concurrentUnits?: boolean };
}

function storageOf(ctx: Context): IStorageSeam {
  const seam = (ctx.root as unknown as { storage?: Partial<IStorageSeam> }).storage;
  if (seam === undefined || typeof seam.unitOfWork !== "function") {
    throw new Error("tools-files reads the `storage` seam, and no storage plugin is mounted");
  }
  return seam as IStorageSeam;
}

/** Plugin `tools-files`: the two file tools, registered once. It reads the storage and `files` seams as they are at each call. */
export default definePlugin<FileToolOptions>({
  name: "tools-files",
  inject: ["tools"],
  async apply(ctx, options) {
    const given = FileToolOptionsSchema.parse(options);
    // the conversation of the call being run: inside a turn, the tools read through the turn's own unit (a second one would wait for its lease)
    const calling = new AsyncLocalStorage<string | null | undefined>();
    const open: FileToolsInit["open"] = async () => {
      const turnUnit = turnUnitOf(calling.getStore());
      if (turnUnit !== undefined) {
        return { uow: turnUnit, release: async () => undefined };
      }
      const storage = storageOf(ctx);
      const uow = await storage.unitOfWork();
      return { uow, release: async () => (storage.capabilities?.concurrentUnits === true ? await uow.commit() : undefined) };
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
