import { describe, expect, test } from "bun:test";

import { AgentError } from "@agent-harness/client-sdk";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { humanBytes, messageFor, reasonOf } from "@agent-harness/app/features/files/ViewerMessages";

const failure = (code: string, details: Record<string, unknown> | null = null): string => reasonOf(new AgentError({ code, message: "x", details }));

describe("messageFor", () => {
  test.each([
    ["path_not_granted", failure(AiErrorCode.PathNotGranted), "This file is not in a folder you granted."],
    ["file_too_large", failure(AiErrorCode.FileTooLarge, { size: 5_000_000, maxBytes: 1_048_576 }), "Too large to open (4.8 MB, limit 1.0 MB)."],
    ["file_too_large without numbers", failure(AiErrorCode.FileTooLarge), "Too large to open."],
    ["binary_file", failure(AiErrorCode.BinaryFile), "Binary file: not shown."],
    ["another code", failure("something_else"), "The file could not be read."],
    ["not an AgentError", reasonOf(new Error("boom")), "The file could not be read."],
    ["not our string", "garbage", "The file could not be read."],
  ])("%s", (_name, reason, message) => {
    expect(messageFor(reason)).toBe(message);
  });
});

describe("humanBytes", () => {
  test.each([
    [512, "512 B"],
    [1536, "1.5 KB"],
    [2 * 1024 * 1024, "2.0 MB"],
  ])("%d", (bytes, text) => {
    expect(humanBytes(bytes)).toBe(text);
  });
});
