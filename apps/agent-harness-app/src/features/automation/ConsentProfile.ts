// The pure part of "Load allow list into origins" in the Browser consent dialog (docs/BROWSER_PROFILES.md, "Pickers and consent"). Loading only fills the text; nothing is granted until Approve.

import { BROWSER_CONSENT_MAX_ORIGINS } from "@agent-harness/protocol/BrowserAutomation";
import { BrowserAccessProfileMode } from "../../../../../packages/core/src/BrowserProfiles";
import type { ProfileRow } from "../settings/BrowserProfiles";

const WILDCARD_PREFIX = "*.";

export type ProfileLoad =
  | { readonly kind: "loaded"; readonly text: string; readonly loaded: number; readonly skippedWildcards: number; readonly truncated: number }
  | { readonly kind: "deny_list" }
  | { readonly kind: "nothing" };

/** The origins text after loading an allow list: the lines already there are kept, each exact host adds a distinct `https://host` line, up to the grant cap. A deny list cannot load. */
export function loadProfileOrigins(profile: Pick<ProfileRow, "mode" | "patterns">, existingText: string): ProfileLoad {
  if (profile.mode !== BrowserAccessProfileMode.AllowList) return { kind: "deny_list" };
  const lines = existingText.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean);
  const exact = profile.patterns.filter((pattern) => !pattern.startsWith(WILDCARD_PREFIX));
  const skippedWildcards = profile.patterns.length - exact.length;
  if (exact.length === 0) return { kind: "nothing" };
  const kept = [...new Set(lines)];
  const added = exact.map((host) => `https://${host}`).filter((origin) => !kept.includes(origin));
  const room = Math.max(0, BROWSER_CONSENT_MAX_ORIGINS - kept.length);
  const taken = [...new Set(added)].slice(0, room);
  return { kind: "loaded", text: [...kept, ...taken].join("\n"), loaded: taken.length, skippedWildcards, truncated: new Set(added).size - taken.length };
}
