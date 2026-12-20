
import { createHash } from "node:crypto";

import type { ComputerProfileContent } from "./ComputerProfiles";

export function computerProfileRevision(profile: ComputerProfileContent): string {
  const content = { name: profile.name, description: profile.description, mode: profile.mode, patterns: [...profile.patterns] };
  return createHash("sha256").update(JSON.stringify(content)).digest("hex").slice(0, 12);
}
