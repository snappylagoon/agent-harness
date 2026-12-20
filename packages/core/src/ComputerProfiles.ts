
import { toolGroupSlug } from "./ToolGroups";

export const ComputerAccessProfileMode = { AllowList: "allow_list", DenyList: "deny_list" } as const;
export type ComputerAccessProfileMode = (typeof ComputerAccessProfileMode)[keyof typeof ComputerAccessProfileMode];

export const ComputerProfileErrorCode = {
  NotFound: "computer_profile_not_found",
  NameTaken: "computer_profile_name_taken",
  InvalidPattern: "computer_profile_invalid_pattern",
} as const;
export type ComputerProfileErrorCode = (typeof ComputerProfileErrorCode)[keyof typeof ComputerProfileErrorCode];

export const computerProfileSlug: (name: string) => string = toolGroupSlug;

export type ComputerProfileContent = {
  readonly name: string;
  readonly description: string;
  readonly mode: ComputerAccessProfileMode;
  readonly patterns: readonly string[];
};
