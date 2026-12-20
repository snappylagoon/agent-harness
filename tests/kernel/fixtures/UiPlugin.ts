import { definePlugin } from "@agent-harness/kernel";

type IModule = { readonly plugin: string; readonly file: string; readonly css?: string; readonly hash: string };
export default definePlugin<{ readonly entries: Readonly<Record<string, Readonly<Record<string, unknown>>>>; readonly modules?: Readonly<Record<string, IModule>> }>({
  name: "ui-fixture",
  inject: ["ui"],
  apply(ctx, options) {
    for (const [id, manifest] of Object.entries(options.entries)) {
      ctx.ui.register(id, { manifest, ...(options.modules?.[id] === undefined ? {} : { module: options.modules[id] }) }, ctx);
    }
  },
});
