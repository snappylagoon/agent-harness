import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";

import { newSessionApprovalAsk } from "@agent-harness/sessions";
import { fileUnit, seedSession, START } from "../db/support";

const LATER = new Date(START.getTime() + 300_000);

/** A store with one committed pending ask: its path, so each person gets a connection of their own, and the ask's id. */
async function committedAsk(): Promise<{ path: string; id: string }> {
  const path = join(mkdtempSync(join(tmpdir(), "claims-")), "claims.sqlite");
  const uow = fileUnit(path, true);
  const s = await seedSession(uow);
  const ask = newSessionApprovalAsk({ askId: "k", rootSessionId: s.session.id, raisedSessionId: s.session.id, raisedTurnId: "t", path: [s.session.id], tool: "bash", createdAt: START });
  await uow.approvalAsks.add(ask);
  await uow.commit();
  return { path, id: ask.id };
}

describe("approval_claims", () => {
  test("two people claiming one ask give one winner", async () => {
    const { path, id } = await committedAsk();
    const claim = async (person: string) => {
      const uow = fileUnit(path, false);
      const result = await uow.approvalClaims.claim(id, person, START, LATER);
      await uow.commit();
      return result;
    };
    const results = await Promise.all([claim("ann"), claim("bob")]);
    expect(results.map((r) => r.outcome).sort()).toEqual(["claimed", "taken"]);
    expect(results[0]!.claim.claimedBy).toBe(results[1]!.claim.claimedBy);
  });

  test("a refresh keeps the holder, and a settle deletes the row", async () => {
    const { path, id } = await committedAsk();
    const uow = fileUnit(path, false);
    expect((await uow.approvalClaims.claim(id, "ann", START, LATER)).outcome).toBe("claimed");
    const again = await uow.approvalClaims.claim(id, "ann", START, new Date(LATER.getTime() + 1000));
    expect(again.outcome).toBe("refreshed");
    expect((await uow.approvalClaims.ofApprovals([id])).length).toBe(1);
    await uow.approvalAsks.close(id, { state: "answered", answeredBy: "bob", at: START });
    expect(await uow.approvalClaims.get(id)).toBeNull();
    await uow.commit();
  });
});
