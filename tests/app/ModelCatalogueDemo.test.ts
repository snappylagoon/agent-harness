import { expect, test } from "bun:test";

import { createDemoBackend } from "@agent-harness/app/demo/Backend";

// The demo's model catalogue through the real client, every answer checked against the protocol's schema (validate: true). No model is ever called.

const setup = () => {
  const { client } = createDemoBackend({ validate: true });
  const turns = { started: 0 };
  const start = client.turns.start.bind(client.turns);
  client.turns.start = ((params: never) => {
    turns.started += 1;
    return start(params);
  }) as never;
  return { client, turns };
};

test("the catalogue lists the four lists, and a link says where each field comes from", async () => {
  const { client } = setup();
  const catalogue = await client.modelCatalogue.read({});
  expect(catalogue.models.map((row) => row.id)).toContain("acme/swift");
  expect(catalogue.models.every((row) => row.origin === "shipped")).toBe(true);
  const link = catalogue.links.find((row) => row.id === "demo-cloud:acme.deep-v2")!;
  expect(link.inherited).toMatchObject({ context_length: "model", max_completion_tokens: "provider_default", "pricing.prompt": "model" });
  expect((await client.modelCatalogue.read({ kind: "model", id: "acme/deep" })).models.length).toBe(1);
});

test("a shipped row is patched, a null field is cleared, and a reset gives it back", async () => {
  const { client } = setup();
  const swift = () => client.modelCatalogue.read({ kind: "model", id: "acme/swift" }).then((one) => one.models[0]!);
  await client.modelCatalogue.apply({ ops: [{ kind: "model", op: "upsert", id: "acme/swift", patch: { name: "Swift 2" } }] });
  expect(await swift()).toMatchObject({ origin: "patched", fields: { name: "Swift 2", context_length: 200_000 } });
  await client.modelCatalogue.apply({ ops: [{ kind: "model", op: "unset", id: "acme/swift", patch: { context_length: null } }] });
  expect((await swift()).fields).not.toHaveProperty("context_length");
  await client.modelCatalogue.apply({ ops: [{ kind: "model", op: "reset", id: "acme/swift" }] });
  expect(await swift()).toMatchObject({ origin: "shipped", fields: { name: "Acme Swift", context_length: 200_000 } });
});

test("a refused edit writes nothing, and says why", async () => {
  const { client } = setup();
  const refused = client.modelCatalogue.apply({
    ops: [
      { kind: "model", op: "upsert", id: "acme/swift", patch: { name: "Changed" } },
      { kind: "provider", op: "upsert", id: "local", patch: { credential_ref: "sk-ant-1234567890" } },
    ],
  });
  await expect(refused).rejects.toMatchObject({ code: "model_invalid" });
  expect((await client.modelCatalogue.read({ kind: "model", id: "acme/swift" })).models[0]!.fields).toMatchObject({ name: "Acme Swift" });
});

test("testing a connection answers its checks and calls no model", async () => {
  const { client, turns } = setup();
  const result = await client.modelCatalogue.test({ provider: "demo-cloud" });
  expect(result.checks.map((check) => check.name)).toEqual(["reachable", "credentials"]);
  expect((await client.modelCatalogue.test({ link: "local:northwind-open" })).checks.map((check) => check.name)).toContain("model listed");
  expect(turns.started).toBe(0);
});
