import { describe, expect, test } from "bun:test";
import { geminiConverter } from "@agent-harness/core/converters/gemini/index";

import { expectValidError } from "../Support";

const body = (status: string, message = "msg") => ({ error: { code: 0, message, status } });

describe("a Gemini failure becomes the OpenRouter error (the gRPC status and the snake_case code)", () => {
  test.each([
    ["INVALID_ARGUMENT", "invalid_request", 400, "invalid_request", false],
    ["FAILED_PRECONDITION", "failed_precondition", 400, "precondition_failed", false],
    ["OUT_OF_RANGE", "out_of_range", 400, "invalid_request", false],
    ["UNAUTHENTICATED", "authentication", 401, "authentication", false],
    ["PERMISSION_DENIED", "permission_denied", 403, "permission_denied", false],
    ["NOT_FOUND", "model_not_found", 404, "not_found", false],
    ["ALREADY_EXISTS", "already_exists", 400, "precondition_failed", false],
    ["ABORTED", "aborted", 400, "precondition_failed", true],
    ["RESOURCE_EXHAUSTED", "quota_exceeded", 429, "rate_limit_exceeded", true],
    ["CANCELLED", "cancelled", 408, "timeout", true],
    ["INTERNAL", "api_error", 500, "server", true],
    ["UNIMPLEMENTED", "unimplemented", 400, "invalid_request", false],
    ["UNAVAILABLE", "service_unavailable", 503, "provider_unavailable", true],
    ["DEADLINE_EXCEEDED", "deadline_exceeded", 524, "timeout", true],
  ])("%s / %s", (grpc, code, status, errorType, retryable) => {
    for (const named of [grpc, code]) {
      const mapped = geminiConverter.errorMap({ body: { error: { code: 0, message: "msg", status: named } } });
      expect(mapped).toMatchObject({ status, retryable, body: { error: { code: status, metadata: { error_type: errorType, provider_code: named } } } });
      expectValidError(mapped.body);
    }
  });

  test.each([
    ["an HTTP status and a numeric code", { status: 429, body: { error: { code: 429, message: "slow" } } }, 429, "rate_limit_exceeded"],
    ["a numeric code only (an in-stream payload)", { body: { error: { code: 503, message: "busy" } } }, 503, "provider_unavailable"],
    ["a status with no body", { status: 504 }, 524, "timeout"],
    ["an unknown status", { status: 418, body: "teapot" }, 500, "unmapped"],
    ["a status the table does not know", { status: 502 }, 502, "unmapped"],
  ])("%s", (_name, failure, status, errorType) => {
    expect(geminiConverter.errorMap(failure)).toMatchObject({ status, body: { error: { metadata: { error_type: errorType } } } });
  });

  test("a 400 about the size of the prompt is context_length_exceeded", () => {
    const mapped = geminiConverter.errorMap({ body: body("INVALID_ARGUMENT", "The input token count (1200000) exceeds the maximum number of tokens allowed (1048576).") });
    expect(mapped.body.error.metadata.error_type).toBe("context_length_exceeded");
  });
});
