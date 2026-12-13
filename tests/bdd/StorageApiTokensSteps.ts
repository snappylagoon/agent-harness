import { expect } from "bun:test";

import { newApiTokenRecord } from "@agent-harness/sessions/records/index";
import { inUnit, storeOf } from "./StorageSteps";
import { steps } from "./Steps";
import { World } from "./World";

// The conformance steps of the API tokens (`api_tokens`): what every database must do the same. No session is needed.

const BASE = Date.UTC(2026, 0, 1);
const minute = (n: number): Date => new Date(BASE + n * 60_000);
const hashOf = (id: string): string => id.charCodeAt(0).toString(16).padStart(2, "0").repeat(32);

const tokenOf = (id: string, tenant: string, caller: string) =>
  newApiTokenRecord({
    id,
    tenant,
    callerId: caller,
    callerKind: "service",
    callerName: "é caller",
    name: `token ${id}`,
    secretHash: hashOf(id),
    pepperVersion: 2,
    scopes: ["sessions:read", "turns:run"],
    createdBy: "admin",
    createdAt: minute(Number(id.charCodeAt(0))),
    expiresAt: minute(1000),
  });

steps.step("these api tokens are stored:", async (world: World, rows: string[][]) => {
  await inUnit(storeOf(world), async (uow) => {
    for (const [id, tenant, caller] of rows.slice(1) as [string, string, string][]) {
      await uow.apiTokens.create(tokenOf(id, tenant, caller));
    }
  });
});

steps.step("the api token {string} is stored and reads back as it was", async (world: World, id: string) => {
  const store = storeOf(world);
  const written = tokenOf(id, "acme", "ann");
  await inUnit(store, async (uow) => await uow.apiTokens.create(written));
  expect(await inUnit(store, async (uow) => await uow.apiTokens.getForAuth(id))).toEqual(written);
  expect(await inUnit(store, async (uow) => await uow.apiTokens.getForAuth("no-such-token"))).toBeNull();
});

steps.step("the list of tenant {string} for caller {string} is {string} with no hash", async (world: World, tenant: string, caller: string, listed: string) => {
  const rows = await inUnit(storeOf(world), async (uow) => await uow.apiTokens.list(tenant, caller === "" ? {} : { callerId: caller }));
  expect(rows.map((row) => row.id).join(",")).toBe(listed);
  expect(rows.every((row) => !("secretHash" in row))).toBe(true);
});

steps.step("touching the api token {string} at minute {int} sets its last use to minute {int}", async (world: World, id: string, at: number, expected: number) => {
  const store = storeOf(world);
  await inUnit(store, async (uow) => await uow.apiTokens.touch(id, minute(at)));
  expect((await inUnit(store, async (uow) => await uow.apiTokens.getForAuth(id)))!.lastUsedAt).toEqual(minute(expected));
});

steps.step("revoking the api token {string} at minutes {string} answers {string} and it stays revoked at minute {int}", async (world: World, id: string, minutes: string, answers: string, first: number) => {
  const store = storeOf(world);
  const given: boolean[] = [];
  for (const at of minutes.split(",")) {
    given.push(await inUnit(store, async (uow) => await uow.apiTokens.revoke(id, minute(Number(at)))));
  }
  expect(given.join(",")).toBe(answers);
  expect((await inUnit(store, async (uow) => await uow.apiTokens.getForAuth(id)))!.revokedAt).toEqual(minute(first));
});
