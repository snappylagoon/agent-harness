import { expect, test } from "bun:test";

import { runFake } from "../../scripts/CapabilitySampleLive";


test("the fake run of the capability sample proof holds every fact", async () => {
  const { ok, facts } = await runFake();
  const failed = facts.filter((fact) => fact.ok === false).map((fact) => `${fact.step}: ${fact.name} (${fact.detail})`);
  expect(failed).toEqual([]);
  expect(ok).toBe(true);
}, 120_000);
