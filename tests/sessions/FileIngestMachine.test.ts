import { describe, expect, test } from "bun:test";

import {
  FILE_INGEST_STATES,
  FileIngestState,
  IngestEventKind,
  isClaimable,
  newSessionFile,
  ingestSources,
  ingestStep,
  ingestTarget,
} from "@agent-harness/sessions/records/index";
import type { IngestEvent } from "@agent-harness/sessions/records/index";
import { START, fresh, seedSession } from "../db/support";

const F = FileIngestState;
const K = IngestEventKind;

const EVENTS: readonly IngestEvent[] = [
  { kind: K.Claim },
  { kind: K.Lapse },
  { kind: K.Finish, to: F.Ready },
  { kind: K.Finish, to: F.Failed },
  { kind: K.Finish, to: F.Unsupported },
  { kind: K.Finish, to: F.Pending },
  { kind: K.Fail, exhausted: false },
  { kind: K.Fail, exhausted: true },
  { kind: K.GiveUp },
  { kind: K.ReadNow },
];

/** Where each event starts and ends, by hand. */
function expected(event: IngestEvent): { readonly from: readonly FileIngestState[]; readonly to: FileIngestState } | null {
  switch (event.kind) {
    case K.Claim:
      return { from: [F.Pending], to: F.Extracting };
    case K.Lapse:
      return { from: [F.Extracting], to: F.Pending };
    case K.Finish:
      return ([F.Ready, F.Failed, F.Unsupported] as readonly FileIngestState[]).includes(event.to) ? { from: [F.Extracting], to: event.to } : null;
    case K.Fail:
      return { from: [F.Extracting], to: event.exhausted ? F.Failed : F.Pending };
    case K.GiveUp:
      return { from: [F.Pending], to: F.Failed };
    case K.ReadNow:
      return { from: [F.Pending, F.Skipped, F.Extracting], to: F.Ready };
  }
}

describe("ingestStep: every state against every event", () => {
  const rows = EVENTS.flatMap((event) => FILE_INGEST_STATES.map((state) => [state, event] as const));
  test.each(rows)("%s, %j", (state, event) => {
    const rule = expected(event);
    expect(ingestStep(state, event)).toBe(rule !== null && rule.from.includes(state) ? rule.to : null);
  });

  test.each(EVENTS.map((event) => [event] as const))("%j: sources and target are read off the table", (event) => {
    const rule = expected(event);
    expect([...ingestSources(event)].sort()).toEqual([...(rule?.from ?? [])].sort());
    expect(ingestTarget(event)).toBe(rule?.to ?? null);
  });
});

describe("isClaimable: the one rule of what can be taken now", () => {
  const live = null;
  const gone = new Date(START.getTime() - 1);
  const lease = (seconds: number): Date => new Date(START.getTime() + seconds * 1000);
  const rows: readonly (readonly [string, FileIngestState, Date | null, Date | null, boolean])[] = [
    ["pending", F.Pending, null, live, true],
    ["skipped (read now, though the job leaves it)", F.Skipped, null, live, true],
    ["extracting, the lease runs", F.Extracting, lease(60), live, false],
    ["extracting, the lease ends exactly now", F.Extracting, lease(0), live, true],
    ["extracting, the lease lapsed", F.Extracting, lease(-60), live, true],
    ["ready", F.Ready, null, live, false],
    ["failed", F.Failed, null, live, false],
    ["unsupported", F.Unsupported, null, live, false],
    ["pending but deleted", F.Pending, null, gone, false],
  ];
  test.each(rows)("%s", (_name, ingestState, ingestClaimedUntil, deletedAt, want) => {
    expect(isClaimable({ ingestState, ingestClaimedUntil, deletedAt }, START)).toBe(want);
  });
});

describe("the repository's claim, lease expiry and retry follow the table", () => {
  async function stored(state: FileIngestState) {
    const { uow } = fresh();
    const { session } = await seedSession(uow);
    const file = newSessionFile({
      tenant: session.tenant,
      sessionId: session.id,
      name: "a.pdf",
      mediaType: "application/pdf",
      bytes: 1,
      sha256: "a".repeat(64),
      storeKey: `${session.tenant}/a`,
      createdBy: "ann",
      ingestState: state,
    } as never);
    await uow.sessionFiles.add(file);
    await uow.commit();
    return { uow, id: file.id };
  }
  const lease = (by: string, seconds: number) => ({ by, at: START, until: new Date(START.getTime() + seconds * 1000) });

  test("pending is claimed once; a lapsed lease costs one attempt and the file waits again; a second claim finds it", async () => {
    const { uow, id } = await stored(F.Pending);
    expect((await uow.sessionFiles.claimIngest(5, 3, lease("a", 60))).map((row) => row.id)).toEqual([id]);
    await uow.commit();
    expect(await uow.sessionFiles.claimIngest(5, 3, lease("b", 60))).toHaveLength(0);
    await uow.commit();
    // the lease of "a" ran out before "c" asks: the file is pending again, one attempt spent, and "c" takes it
    const later = { by: "c", at: new Date(START.getTime() + 120_000), until: new Date(START.getTime() + 180_000) };
    const taken = await uow.sessionFiles.claimIngest(5, 3, later);
    await uow.commit();
    expect(taken.map((row) => [row.id, row.ingestState, row.ingestAttempts])).toEqual([[id, F.Extracting, 1]]);
  });

  test("a failed attempt returns the file to pending until the limit, then it is failed", async () => {
    const { uow, id } = await stored(F.Pending);
    for (const [limit, want] of [[3, F.Pending], [2, F.Failed]] as const) {
      await uow.sessionFiles.claimIngest(5, limit, lease("a", 60));
      const after = await uow.sessionFiles.recordIngestFailure(id, "timeout", limit);
      await uow.commit();
      expect(after?.ingestState).toBe(want);
    }
  });

  test("a pending file already tried the most it may be is given up on, and never claimed", async () => {
    const { uow, id } = await stored(F.Pending);
    await uow.sessionFiles.setIngest(id, { ingestAttempts: 5 });
    await uow.commit();
    expect(await uow.sessionFiles.claimIngest(5, 3, lease("a", 60))).toHaveLength(0);
    await uow.commit();
    expect((await uow.sessionFiles.get(id))?.ingestState).toBe(F.Failed);
    await uow.commit();
  });
});
