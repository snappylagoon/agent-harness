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

// protocol Commands.ts is a base package that imports no engine package: its wire catalogue copies the kill stages (`turn_tools`), the
// error lists of the plugin methods (`capability_denied`) and names capabilities in descriptions. `event-bus/src/Types.ts` (the audit kind)
// and `protocol/src/wire/Errors.ts` (the error table) are the same kind of copy.
const CATALOGUE = ["protocol/src/methods/Commands.ts"];

const CAPABILITY = new RegExp(`["'\`](?:${underscored})(?::[^"'\`]*)?["'\`]`, "g");

describe("capability wire strings are spelled in their home", () => {
  test("capability names", () => {
    expect(matchesOutside(CAPABILITY, ["kernel/src/Capabilities.ts", ...CATALOGUE])).toEqual({});
  }, 60_000);

  test("capability_denied", () => {
    const pattern = new RegExp(`["'\`]${escape(AiErrorCode.CapabilityDenied)}["'\`]`, "g");
    expect(matchesOutside(pattern, ["core/src/ErrorCodes.ts", ...CATALOGUE, "event-bus/src/Types.ts", "protocol/src/wire/Errors.ts"])).toEqual({});
  }, 60_000);
});
