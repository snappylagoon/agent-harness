
import { createHash } from "node:crypto";

import type { BrowserProfileContent } from "./BrowserProfiles";

export function browserProfileRevision(profile: BrowserProfileContent): string {
  const content = { name: profile.name, description: profile.description, mode: profile.mode, patterns: [...profile.patterns] };
  return createHash("sha256").update(JSON.stringify(content)).digest("hex").slice(0, 12);
}
