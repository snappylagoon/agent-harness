import { expect, test } from "bun:test";

import { ratchetProblems } from "./Ratchet";
import { matchesOutside } from "./SourceScan";


const DIRECT_POLICY_CALL = /\.(?:canView|canRun|canAdmin)(?:In)?\??\.?\(/g;
const HOMES = ["packages/sessions/src/Access.ts", "packages/sessions/src/services/Support.ts", "packages/plugin-seams/src/Access.ts", "plugins/seams/src/Access.ts"];

test("no session decision outside the resolver (the remaining sites only shrink)", () => {
  expect(ratchetProblems("sessionAccess", matchesOutside(DIRECT_POLICY_CALL, HOMES))).toEqual([]);
}, 60_000);
