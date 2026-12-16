/**
 * The content revision of a browser access profile. Server side only: it hashes with `node:crypto`, so the app must never import this
 * file (the wire words the app can import are in `BrowserProfiles.ts`; tests/guards/BrowserSafeImports.test.ts keeps `node:` out of
 * everything the app reaches).
 */

import { createHash } from "node:crypto";

import type { BrowserProfileContent } from "./BrowserProfiles";

/** The content revision: 12 hex characters of the sha256 of the name, description, mode and patterns (in that key order). It does not move for anything else (id, times). */
export function browserProfileRevision(profile: BrowserProfileContent): string {
  const content = { name: profile.name, description: profile.description, mode: profile.mode, patterns: [...profile.patterns] };
  return createHash("sha256").update(JSON.stringify(content)).digest("hex").slice(0, 12);
}
