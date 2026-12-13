import { expect } from "bun:test";

import { createVisibility } from "@agent-harness/sessions/Access";
import { aiMessageText } from "@agent-harness/core/Messages";
import type { HistoryScan } from "@agent-harness/sessions/repositories/Search";
import { SCAN_BOUND } from "@agent-harness/sessions/search/Rank";
import { storeOf } from "./StorageSteps";
import { steps } from "./Steps";
import type { World } from "./World";

// The conformance steps of the search scans (`uow.search`, docs/STORAGE.md): visibility and tenant are in the SQL, on every
// database the outlines name. They build on the store and the edges and summaries the search storage steps write.

function scanFor(world: World, who: string, tenant: string, timeline: "active" | "all"): { tenant: string; scan: HistoryScan } {
  const session = storeOf(world).session!;
  const person = who === "the owner" ? session.ownerId : who;
  const bound = tenant === "its own" ? session.tenant : tenant;
  return {
    tenant: bound,
    scan: {
      visible: createVisibility({ ownerIds: [person], tenant: bound }),
      sessionTypes: null,
      labels: null,
      since: null,
      until: null,
      timeline,
      edge: null,
      limit: SCAN_BOUND,
    },
  };
}

steps.step(
  "the edges scanned as {string} in the tenant {string} are {string}",
  async (world: World, who: string, tenant: string, expected: string) => {
    const store = storeOf(world);
    const uow = await store.first.unitOfWork();
    const { tenant: bound, scan } = scanFor(world, who, tenant, "active");
    const rows = await uow.search.edges(bound, scan);
    await uow.commit();
    expect(rows.map((row) => `${row.edge}:${row.messageId}:${row.message === null ? "" : aiMessageText(row.message)}@${row.position}`).join(", ")).toBe(
      expected,
    );
  },
);

steps.step(
  "the summaries scanned as {string} in the tenant {string} on the {word} timeline are {string}",
  async (world: World, who: string, tenant: string, timeline: string, expected: string) => {
    const store = storeOf(world);
    const uow = await store.first.unitOfWork();
    const { tenant: bound, scan } = scanFor(world, who, tenant, timeline === "all" ? "all" : "active");
    const rows = await uow.search.summaries(bound, scan);
    await uow.commit();
    expect(rows.map((row) => `${row.content}@${row.position}`).join(", ")).toBe(expected);
  },
);

steps.step(
  "the edges scanned for a tenant {string} that is not the session's, by an owner who sees everything, are {string}",
  async (world: World, tenant: string, expected: string) => {
    const store = storeOf(world);
    const uow = await store.first.unitOfWork();
    const { scan } = scanFor(world, "the owner", "its own", "active");
    const rows = await uow.search.edges(tenant, { ...scan, visible: createVisibility({ everything: true, tenant }) });
    await uow.commit();
    expect(rows.map((row) => row.edge).join(", ")).toBe(expected);
  },
);
