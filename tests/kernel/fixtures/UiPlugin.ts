import { definePlugin } from "@agent-harness/kernel";

// A plugin that puts the entries of its options in the `ui` registry: what a reload of a plugin's manifest looks like to the kernel.
// `entries` maps a local id to a manifest entry; `modules` maps a local id to the descriptor of a module entry's files.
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
