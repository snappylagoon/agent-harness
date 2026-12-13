// The plugin modules a compiled binary needs. The kernel imports a row's module by specifier at run time (`loader.import(row.module)`),
// and `@agent-harness/storage` imports its driver by name (`import(packageName)`): a bundler cannot see those. So the entry imports every module
// statically here and registers it as a virtual module under the specifier the kernel will ask for (Bun.plugin, `build.module`).
import * as clock from "@agent-harness/plugin-clock/System";
import * as storage from "@agent-harness/plugin-storage/Storage";
import * as models from "@agent-harness/plugin-models/Inline";
import * as fake from "@agent-harness/plugin-providers/Fake";
import * as own from "@agent-harness/plugin-harnesses/AgentHarness";
import * as router from "@agent-harness/plugin-harnesses/Router";
import * as seamEmbedding from "@agent-harness/plugin-seams/Embedding";
import * as seamTenant from "@agent-harness/plugin-seams/Tenant";
import * as seamFiles from "@agent-harness/plugin-seams/Files";
import * as seamExtractors from "@agent-harness/plugin-seams/Extractors";
import * as seamAccess from "@agent-harness/plugin-seams/Access";
import * as seamScreen from "@agent-harness/plugin-seams/Screen";
import * as seamTrace from "@agent-harness/plugin-seams/TraceStore";
import * as auth from "@agent-harness/plugin-auth/Auth";
import * as secrets from "@agent-harness/plugin-secrets";

const modules: Record<string, object> = {
  "@agent-harness/plugin-clock/System": clock,
  "@agent-harness/plugin-storage/Storage": storage,
  "@agent-harness/plugin-models/Inline": models,
  "@agent-harness/plugin-providers/Fake": fake,
  "@agent-harness/plugin-harnesses/AgentHarness": own,
  "@agent-harness/plugin-harnesses/Router": router,
  "@agent-harness/plugin-seams/Embedding": seamEmbedding,
  "@agent-harness/plugin-seams/Tenant": seamTenant,
  "@agent-harness/plugin-seams/Files": seamFiles,
  "@agent-harness/plugin-seams/Extractors": seamExtractors,
  "@agent-harness/plugin-seams/Access": seamAccess,
  "@agent-harness/plugin-seams/Screen": seamScreen,
  "@agent-harness/plugin-seams/TraceStore": seamTrace,
  "@agent-harness/plugin-auth/Auth": auth,
  "@agent-harness/plugin-secrets": secrets,
};

/** Make `import(specifier)` find these modules, in a compiled binary as well as under `bun run`. */
export function registerModules(extra: Record<string, object> = {}): void {
  const all = { ...modules, ...extra };
  Bun.plugin({
    name: "embedded-modules",
    setup(build) {
      for (const [specifier, exports] of Object.entries(all)) {
        build.module(specifier, () => ({ exports: { ...exports }, loader: "object" }));
      }
    },
  });
}
