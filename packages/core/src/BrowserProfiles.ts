/**
 * Browser access profiles (docs/BROWSER_PROFILES.md): the wire words in one place. A profile is a name, a description and a list of
 * domain patterns with a mode (allow list or deny list); a person attaches it through the settings layers and the host applies it
 * to every browser tool. Not to be confused with `BrowserProfileMode` of the protocol (fresh or site: the webview data profile).
 */

import { createHash } from "node:crypto";

import { toolGroupSlug } from "./ToolGroups";

/** What a profile's patterns mean: the only hosts allowed, or the hosts refused. */
export const BrowserAccessProfileMode = { AllowList: "allow_list", DenyList: "deny_list" } as const;
export type BrowserAccessProfileMode = (typeof BrowserAccessProfileMode)[keyof typeof BrowserAccessProfileMode];

/** The codes the profile methods refuse with (each a row of the protocol's error table). */
export const BrowserProfileErrorCode = {
  NotFound: "browser_profile_not_found",
  NameTaken: "browser_profile_name_taken",
  InvalidPattern: "browser_profile_invalid_pattern",
} as const;
export type BrowserProfileErrorCode = (typeof BrowserProfileErrorCode)[keyof typeof BrowserProfileErrorCode];

/** The id of a profile: the slug of its name, the same rule as a custom tool group. */
export const browserProfileSlug: (name: string) => string = toolGroupSlug;

export type BrowserProfileContent = {
  readonly name: string;
  readonly description: string;
  readonly mode: BrowserAccessProfileMode;
  readonly patterns: readonly string[];
};

/** The content revision: 12 hex characters of the sha256 of the name, description, mode and patterns (in that key order). It does not move for anything else (id, times). */
export function browserProfileRevision(profile: BrowserProfileContent): string {
  const content = { name: profile.name, description: profile.description, mode: profile.mode, patterns: [...profile.patterns] };
  return createHash("sha256").update(JSON.stringify(content)).digest("hex").slice(0, 12);
}
