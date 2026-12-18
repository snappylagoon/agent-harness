/**
 * Computer access profiles (docs/COMPUTER.md): the wire words in one place. A profile is a name, a description and a list of
 * window patterns (`process:<file name>` or `title:<glob>`) with a mode (allow list or deny list); a person attaches it through the
 * agent layer and the host applies it to every computer tool. Not to be confused with the browser access profiles.
 * The app imports this file, so it stays free of `node:` modules: the content revision, which hashes, is in `ComputerProfileRevision.ts`.
 */

import { toolGroupSlug } from "./ToolGroups";

/** What a profile's patterns mean: the only windows allowed, or the windows refused. */
export const ComputerAccessProfileMode = { AllowList: "allow_list", DenyList: "deny_list" } as const;
export type ComputerAccessProfileMode = (typeof ComputerAccessProfileMode)[keyof typeof ComputerAccessProfileMode];

/** The codes the profile methods refuse with (each a row of the protocol's error table). */
export const ComputerProfileErrorCode = {
  NotFound: "computer_profile_not_found",
  NameTaken: "computer_profile_name_taken",
  InvalidPattern: "computer_profile_invalid_pattern",
} as const;
export type ComputerProfileErrorCode = (typeof ComputerProfileErrorCode)[keyof typeof ComputerProfileErrorCode];

/** The id of a profile: the slug of its name, the same rule as a custom tool group. */
export const computerProfileSlug: (name: string) => string = toolGroupSlug;

export type ComputerProfileContent = {
  readonly name: string;
  readonly description: string;
  readonly mode: ComputerAccessProfileMode;
  readonly patterns: readonly string[];
};
