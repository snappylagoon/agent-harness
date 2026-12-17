import { describe, expect, test } from "bun:test";

import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { PluginCapability } from "@agent-harness/kernel";

import { matchesOutside } from "./SourceScan";

// The capability wire strings and `capability_denied` are spelled once. Strict zero: no ratchet exceptions.
// Only the underscore forms (`contribute_tools`, `events_subscribe:topic`) are matched. The bare common words (`data`, `files`,
// `network`, `fs`, `native`, `secrets`, `vectors`) and their scoped forms are skipped: `files:read` is an auth scope and `data:` a URL scheme.

const escape = (word: string): string => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const names = Object.values(PluginCapability);
const underscored = names.filter((name) => name.includes("_")).map(escape).join("|");

const CAPABILITY = new RegExp(`["'\`](?:${underscored})(?::[^"'\`]*)?["'\`]`, "g");

describe("capability wire strings are spelled in their home", () => {
  test("capability names", () => {
    expect(matchesOutside(CAPABILITY, ["kernel/src/Capabilities.ts"])).toEqual({});
  }, 60_000);

  test("capability_denied", () => {
    const pattern = new RegExp(`["'\`]${escape(AiErrorCode.CapabilityDenied)}["'\`]`, "g");
    expect(matchesOutside(pattern, ["core/src/ErrorCodes.ts"])).toEqual({});
  }, 60_000);
});
