/**
 * The content revision of a computer access profile. Server side only: it hashes with `node:crypto`, so the app must never import this
 * file (the wire words the app can import are in `ComputerProfiles.ts`; tests/guards/BrowserSafeImports.test.ts keeps `node:` out of
 * everything the app reaches).
 */

import { createHash } from "node:crypto";

import type { ComputerProfileContent } from "./ComputerProfiles";

/** The content revision: 12 hex characters of the sha256 of the name, description, mode and patterns (in that key order). It does not move for anything else (id, times). */
export function computerProfileRevision(profile: ComputerProfileContent): string {
  const content = { name: profile.name, description: profile.description, mode: profile.mode, patterns: [...profile.patterns] };
  return createHash("sha256").update(JSON.stringify(content)).digest("hex").slice(0, 12);
}
