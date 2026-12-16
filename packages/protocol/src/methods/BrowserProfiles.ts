import { z } from "zod";

import { BROWSER_PROFILE_LIMITS } from "../BrowserAutomation";
import { defineMethod, methodsOf } from "../Method";
import { Scope } from "../Scopes";
import { HARNESS_PREFIX } from "../wire/Prefixes";
import { page } from "../wire/Pagination";
import { Id } from "../wire/Primitives";

const str = z.string();

/** What the patterns mean: `BrowserAccessProfileMode` in `packages/core`, which the contract mirrors (tests/host/BrowserProfiles.test.ts keeps them equal). Not `BrowserProfileMode` (fresh or site: the webview data profile). */
export const BrowserAccessProfileModeWire = z.enum(["allow_list", "deny_list"]);

const BrowserProfileView = z.object({
  id: str.meta({ description: "A slug of the name unless `profile_id` named it at the first write" }),
  name: str,
  description: str,
  mode: BrowserAccessProfileModeWire,
  patterns: z.array(str).meta({ description: "Lowercase hosts, or `*.` plus a host (subdomains at any depth, not the root)" }),
  revision: str.meta({ description: "12 hex characters of the sha256 of name, description, mode and patterns; moves only with them" }),
  created_at: str.nullable(),
  updated_at: str.nullable(),
});

export const browserProfiles = methodsOf([
  defineMethod({
    method: "browser_profiles.list",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/browser-profiles`, status: 200 },
    summary: "The browser access profiles (host-wide), by name; the model never reads them",
    params: z.strictObject({}),
    result: page(BrowserProfileView),
    errors: [],
    scope: Scope.Any,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "browser_profiles.get",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/browser-profiles/{profile_id}`, status: 200 },
    summary: "One browser access profile by id, or by name when no profile has that id",
    params: z.strictObject({ profile_id: Id.meta({ description: "The profile's id; when none has it, the profile with that name" }) }),
    result: z.object({ profile: BrowserProfileView }),
    errors: ["browser_profile_not_found"],
    scope: Scope.Any,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "browser_profiles.put",
    transport: "rest",
    rest: { verb: "PUT", route: `${HARNESS_PREFIX}/browser-profiles`, status: 200 },
    summary: "Create or replace one browser access profile (host-wide). Its id is the slug of its name unless `profile_id` names the profile to replace, which is how a rename keeps the id",
    params: z.strictObject({
      profile_id: str.min(1).optional().meta({ description: "The profile to replace. Left out, the id is the slug of `name`" }),
      name: str.min(1).max(BROWSER_PROFILE_LIMITS.nameChars).meta({ description: "Unique among the profiles" }),
      description: str.max(BROWSER_PROFILE_LIMITS.descriptionChars).default(""),
      mode: BrowserAccessProfileModeWire,
      patterns: z.array(str.max(BROWSER_PROFILE_LIMITS.patternChars)).max(BROWSER_PROFILE_LIMITS.patterns).meta({ description: "Hosts or `*.` plus a host: trimmed, lowercased, repeats dropped; no scheme, port, path, IP address or bare `*`" }),
    }),
    result: z.object({ profile: BrowserProfileView }),
    errors: ["browser_profile_name_taken", "browser_profile_invalid_pattern", "invalid_input"],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "browser_profiles.delete",
    transport: "rest",
    rest: { verb: "DELETE", route: `${HARNESS_PREFIX}/browser-profiles/{profile_id}`, status: 200 },
    summary: "Remove one browser access profile",
    params: z.strictObject({ profile_id: Id }),
    result: z.object({ removed: z.boolean() }),
    errors: ["browser_profile_not_found"],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: false,
  }),
]);
