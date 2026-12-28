import { describe, expect, test } from "bun:test";

import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { PluginCapability } from "@agent-harness/kernel";

import { matchesOutside } from "./SourceScan";


const escape = (word: string): string => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const names = Object.values(PluginCapability);
const underscored = names.filter((name) => name.includes("_")).map(escape).join("|");

const CATALOGUE = ["protocol/src/methods/Commands.ts"];

const CAPABILITY = new RegExp(`["'\`](?:${underscored})(?::[^"'\`]*)?["'\`]`, "g");

describe("capability wire strings are spelled in their home", () => {
  test("capability names", () => {
    expect(matchesOutside(CAPABILITY, ["protocol/src/PluginCapabilities.ts", ...CATALOGUE])).toEqual({});
  }, 60_000);

  test("capability_denied", () => {
    const pattern = new RegExp(`["'\`]${escape(AiErrorCode.CapabilityDenied)}["'\`]`, "g");
    expect(matchesOutside(pattern, ["core/src/ErrorCodes.ts", ...CATALOGUE, "event-bus/src/Types.ts", "protocol/src/wire/Errors.ts"])).toEqual({});
  }, 60_000);
});
