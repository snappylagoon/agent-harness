import { expect, test } from "bun:test";

import { ratchetProblems } from "./Ratchet";
import { matchesOutside } from "./SourceScan";

// One place asks the access policy about one session: `sessionAccess` (services/Support.ts), which reads the project binding and
// the caller's role, so a read, a watch and a listing cannot disagree (the header of `Access.ts`). A direct `access.canView(` /
// `.canRun(` / `.canAdmin(` anywhere else is a second decision. The sites that existed are in `ratchet-exceptions.json` and may only shrink.

const DIRECT_POLICY_CALL = /\.(?:canView|canRun|canAdmin)(?:In)?\??\.?\(/g;
// the policy itself, the resolver, and the seam that forwards to the live policy
const HOMES = ["packages/sessions/src/Access.ts", "packages/sessions/src/services/Support.ts", "packages/plugin-seams/src/Access.ts"];

test("no session decision outside the resolver (the remaining sites only shrink)", () => {
  expect(ratchetProblems("sessionAccess", matchesOutside(DIRECT_POLICY_CALL, HOMES))).toEqual([]);
}, 60_000);
