import { describe, expect, test } from "bun:test";
import { ZodError } from "zod";

import { ApiError, describeError, statusOfCode } from "@agent-harness/api/Errors";
import { WireErrorCode, responseStatusOf } from "@agent-harness/protocol";
import { LeaseTimeoutError } from "@agent-harness/storage/orm/mikro/Unit";


describe("the API's error statuses are the protocol's", () => {
  test.each(Object.values(WireErrorCode))("%s", (code) => {
    expect(statusOfCode(code)).toBe(responseStatusOf(code));
    expect(new ApiError(code, "m").status).toBe(responseStatusOf(code));
    expect(describeError(new ApiError(code, "m")).status).toBe(responseStatusOf(code));
  });

  test("a schema refusal and an unknown setting carry the table's status", () => {
    expect(describeError(new ZodError([])).status).toBe(responseStatusOf(WireErrorCode.InvalidParams));
  });
});

describe("a lease timeout is a busy host, not an internal error", () => {
  test("it is a 503 with its own code and its message, and it is not logged as unhandled", () => {
    const logged: unknown[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => void logged.push(args);
    try {
      const out = describeError(new LeaseTimeoutError("host.withEnv", 15_001, "host.facts", 15_195));
      expect(out.status).toBe(503);
      expect(out.error.code).toBe("lease_timeout");
      expect(out.error.message).toContain('held by "host.facts"');
      expect(logged).toEqual([]);
    } finally {
      console.error = original;
    }
  });
});
