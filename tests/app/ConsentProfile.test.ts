import { expect, test } from "bun:test";
import { BROWSER_CONSENT_MAX_ORIGINS } from "@agent-harness/protocol/BrowserAutomation";
import { loadProfileOrigins } from "@agent-harness/app/features/automation/ConsentProfile";
import { BrowserAccessProfileMode } from "../../packages/core/src/BrowserProfiles";

const allow = (...patterns: string[]) => ({ mode: BrowserAccessProfileMode.AllowList, patterns });
const many = Array.from({ length: BROWSER_CONSENT_MAX_ORIGINS + 3 }, (_, index) => `h${index}.example.com`);

test.each([
  ["exact hosts become https origins", allow("a.example.com", "b.example.com"), "", { kind: "loaded", text: "https://a.example.com\nhttps://b.example.com", loaded: 2, skippedWildcards: 0, truncated: 0 }],
  ["a deny list cannot load", { mode: BrowserAccessProfileMode.DenyList, patterns: ["a.example.com"] }, "", { kind: "deny_list" }],
  ["wildcards are skipped and counted", allow("*.example.com"), "", { kind: "nothing" }],
  ["mixed exact and wildcard", allow("a.example.com", "*.b.com"), "", { kind: "loaded", text: "https://a.example.com", loaded: 1, skippedWildcards: 1, truncated: 0 }],
  ["duplicates collapse and existing lines stay", allow("a.example.com", "b.example.com"), "https://a.example.com\n", { kind: "loaded", text: "https://a.example.com\nhttps://b.example.com", loaded: 1, skippedWildcards: 0, truncated: 0 }],
  ["an empty allow list has nothing", allow(), "", { kind: "nothing" }],
  ["the cap truncates and counts the rest", allow(...many), "https://kept.example.com", { kind: "loaded", text: ["https://kept.example.com", ...many.slice(0, BROWSER_CONSENT_MAX_ORIGINS - 1).map((host) => `https://${host}`)].join("\n"), loaded: BROWSER_CONSENT_MAX_ORIGINS - 1, skippedWildcards: 0, truncated: 4 }],
] as const)("loadProfileOrigins: %s", (_name, profile, existing, expected) => {
  expect(loadProfileOrigins(profile, existing)).toEqual(expected);
});
