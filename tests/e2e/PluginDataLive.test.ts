import { expect, test } from "bun:test";

import { parseSse, restOf, runFake } from "../../scripts/PluginDataLive";

// The opt-in live proof script in its --fake mode (no AWS, no browser): a real server, the fake provider and fake embeddings, steps 1 to 5.

test("the fake run of the plugin data proof holds every fact", async () => {
  const { ok, facts } = await runFake();
  const failed = facts.filter((fact) => fact.ok === false).map((fact) => `${fact.step}: ${fact.name} (${fact.detail})`);
  expect(failed).toEqual([]);
  expect(ok).toBe(true);
  for (const name of ["PATCH with the stale version is 409", "SSE reconnect with Last-Event-ID replays the update", "a derived note exists in the database", "no approval ask exists for the session (database)"]) {
    expect(facts.find((fact) => fact.name === name)?.ok, name).toBe(true);
  }
}, 120_000);

test("the pure helpers: SSE frames and catalogue routes", () => {
  expect(parseSse('retry: 3000\n\nid: 7\nevent: create\ndata: {"op":"create"}\n\n: ping\n\n')).toEqual([{ id: "7", event: "create", data: { op: "create" } }]);
  expect(restOf("plugin_data.get", { plugin: "p", collection: "c", id: "1" })?.path).toEndWith("/plugin-data/p/c/records/1");
  expect(restOf("no.such.method")).toBeNull();
});
