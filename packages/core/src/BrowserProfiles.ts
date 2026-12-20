
import { toolGroupSlug } from "./ToolGroups";

export const BrowserAccessProfileMode = { AllowList: "allow_list", DenyList: "deny_list" } as const;
export type BrowserAccessProfileMode = (typeof BrowserAccessProfileMode)[keyof typeof BrowserAccessProfileMode];

export const BrowserProfileErrorCode = {
  NotFound: "browser_profile_not_found",
  NameTaken: "browser_profile_name_taken",
  InvalidPattern: "browser_profile_invalid_pattern",
} as const;
export type BrowserProfileErrorCode = (typeof BrowserProfileErrorCode)[keyof typeof BrowserProfileErrorCode];

export const browserProfileSlug: (name: string) => string = toolGroupSlug;

export type BrowserProfileContent = {
  readonly name: string;
  readonly description: string;
  readonly mode: BrowserAccessProfileMode;
  readonly patterns: readonly string[];
};
