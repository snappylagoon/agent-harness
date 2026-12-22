import { afterEach, expect, test } from "bun:test";

import { AiErrorCode } from "@agent-harness/core";
import { bootHarness, definePlugin } from "@agent-harness/kernel";
import type { IKernel } from "@agent-harness/kernel";
import { SecretStore, liveSecrets } from "@agent-harness/plugin-secrets";
import { SecretError } from "@agent-harness/sessions/secrets/SecretStore";
import type { ISecretProvider } from "@agent-harness/sessions/secrets/SecretStore";

const VALUE = "fake-token-value-1234567890";
const kernels: IKernel[] = [];

const provider: ISecretProvider = {
  scheme: "fake",
  resolve: async (ref, scope) => (scope.tenant === "acme" && ref.path === "token" ? VALUE : null),
};

// A plugin that adds a secret scheme, written only with public entry points.
const fakeSecrets = definePlugin({
  name: "fake-secrets",
  apply(ctx) {
    const store = liveSecrets(ctx);
    if (store !== null && "addProvider" in store) {
      (store as SecretStore).addProvider(provider);
    }
  },
});

// The secrets plugin is mounted first, then the fake plugin applies on the same root.
async function world(): Promise<SecretStore> {
  const kernel = await bootHarness({ plugins: [{ id: "secrets", module: "@agent-harness/plugin-secrets", options: { providers: ["env"] } }] });
  kernels.push(kernel);
  await fakeSecrets.apply(kernel.root, {});
  return liveSecrets(kernel.root) as SecretStore;
}

afterEach(async () => {
  await Promise.all(kernels.splice(0).map((kernel) => kernel.dispose()));
});

test("a plugin adds its scheme and the store resolves it", async () => {
  const store = await world();
  expect(store.schemes()).toContain("fake");
  expect(await store.resolve("secret:fake:token", { tenant: "acme" })).toBe(VALUE);
});

test("a path the provider does not know is a not-found error", async () => {
  const store = await world();
  const failure = await store.resolve("secret:fake:other", { tenant: "acme" }).catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(SecretError);
  expect((failure as SecretError).code).toBe(AiErrorCode.SecretNotFound);
});

test("a resolved value is registered with the redactor", async () => {
  const store = await world();
  await store.resolve("secret:fake:token", { tenant: "acme" });
  expect(store.redactor.scrub(`header ${VALUE}`)).not.toContain(VALUE);
});
