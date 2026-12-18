import { z } from "zod";

import { COMPUTER_PROFILE_LIMITS } from "../ComputerAutomation";
import { defineMethod, methodsOf } from "../Method";
import { Scope } from "../Scopes";
import { HARNESS_PREFIX } from "../wire/Prefixes";
import { page } from "../wire/Pagination";
import { Id } from "../wire/Primitives";

const str = z.string();

/** What the patterns mean: `ComputerAccessProfileMode` in `packages/core`, which the contract mirrors (tests/host/ComputerProfiles.test.ts keeps them equal). */
export const ComputerAccessProfileModeWire = z.enum(["allow_list", "deny_list"]);

const ComputerProfileView = z.object({
  id: str.meta({ description: "A slug of the name unless `profile_id` named it at the first write" }),
  name: str,
  description: str,
  mode: ComputerAccessProfileModeWire,
  patterns: z.array(str).meta({ description: "`process:<file name>` or `title:<glob>` (`*` matches any run), lowercase" }),
  revision: str.meta({ description: "12 hex characters of the sha256 of name, description, mode and patterns; moves only with them" }),
  created_at: str.nullable(),
  updated_at: str.nullable(),
});

export const computerProfiles = methodsOf([
  defineMethod({
    method: "computer_profiles.list",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/computer-profiles`, status: 200 },
    summary: "The computer access profiles (host-wide), by name; the model never reads them",
    params: z.strictObject({}),
    result: page(ComputerProfileView),
    errors: [],
    scope: Scope.Any,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "computer_profiles.get",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/computer-profiles/{profile_id}`, status: 200 },
    summary: "One computer access profile by id, or by name when no profile has that id",
    params: z.strictObject({ profile_id: Id.meta({ description: "The profile's id; when none has it, the profile with that name" }) }),
    result: z.object({ profile: ComputerProfileView }),
    errors: ["computer_profile_not_found"],
    scope: Scope.Any,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "computer_profiles.put",
    transport: "rest",
    rest: { verb: "PUT", route: `${HARNESS_PREFIX}/computer-profiles`, status: 200 },
    summary: "Create or replace one computer access profile (host-wide). Its id is the slug of its name unless `profile_id` names the profile to replace, which is how a rename keeps the id",
    params: z.strictObject({
      profile_id: str.min(1).optional().meta({ description: "The profile to replace. Left out, the id is the slug of `name`" }),
      name: str.min(1).max(COMPUTER_PROFILE_LIMITS.nameChars).meta({ description: "Unique among the profiles" }),
      description: str.max(COMPUTER_PROFILE_LIMITS.descriptionChars).default(""),
      mode: ComputerAccessProfileModeWire,
      patterns: z.array(str.max(COMPUTER_PROFILE_LIMITS.patternChars)).max(COMPUTER_PROFILE_LIMITS.patterns).meta({ description: "`process:<file name>` or `title:<glob>`: trimmed, lowercased, repeats dropped; a title needs a non-`*` character" }),
    }),
    result: z.object({ profile: ComputerProfileView }),
    errors: ["computer_profile_name_taken", "computer_profile_invalid_pattern", "invalid_input"],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "computer_profiles.delete",
    transport: "rest",
    rest: { verb: "DELETE", route: `${HARNESS_PREFIX}/computer-profiles/{profile_id}`, status: 200 },
    summary: "Remove one computer access profile",
    params: z.strictObject({ profile_id: Id }),
    result: z.object({ removed: z.boolean() }),
    errors: ["computer_profile_not_found"],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: false,
  }),
]);
