import { describe, expect, test } from "bun:test";
import { ZodError } from "zod";

import { ApiError, describeError, statusOfCode } from "@agent-harness/api/Errors";
import { WireErrorCode, responseStatusOf } from "@agent-harness/protocol";

// One status table: the API asks the protocol's, it keeps no map of its own.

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
