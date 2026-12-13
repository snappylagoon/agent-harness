import { describe, expect, test } from "bun:test";

import { anthropicConverter } from "@agent-harness/core/converters/anthropic/index";
import { zApiError } from "@agent-harness/openrouter";

const body = (type: string, message: string, requestId?: string) => ({ type: "error", error: { type, message }, ...(requestId === undefined ? {} : { request_id: requestId }) });

describe("an Anthropic failure becomes the OpenRouter error", () => {
  test.each([
    ["invalid_request_error", 400, "invalid_request", 400, false],
    ["authentication_error", 401, "authentication", 401, false],
    ["billing_error", 402, "payment_required", 402, false],
    ["permission_error", 403, "permission_denied", 403, false],
    ["not_found_error", 404, "not_found", 404, false],
    ["conflict_error", 409, "precondition_failed", 400, true],
    ["request_too_large", 413, "payload_too_large", 413, false],
    ["rate_limit_error", 429, "rate_limit_exceeded", 429, true],
    ["api_error", 500, "server", 500, true],
    ["timeout_error", 504, "timeout", 524, true],
    ["overloaded_error", 529, "provider_overloaded", 529, true],
  ])("%s (HTTP %d)", (type, http, errorType, status, retryable) => {
    const mapped = anthropicConverter.errorMap({ status: http, body: body(type, "msg") });
    expect(mapped).toMatchObject({ status, retryable, body: { error: { code: status, metadata: { error_type: errorType, provider_code: type } } } });
    expect(zApiError.safeParse(mapped.body).success).toBe(true);
  });

  test.each([
    ["a prompt over the window", "prompt is too long: 250000 tokens > 200000 maximum", "context_length_exceeded"],
    ["max_tokens over the model's cap", "max_tokens: 100000 > 64000, which is the maximum allowed number of output tokens", "max_tokens_exceeded"],
    ["any other 400", "messages.0.content: Input should be a valid list", "invalid_request"],
  ])("a 400 for %s", (_name, message, errorType) => {
    expect(anthropicConverter.errorMap({ status: 400, body: body("invalid_request_error", message) }).body.error.metadata.error_type).toBe(errorType);
  });

  test("the request id travels in the message", () => {
    expect(anthropicConverter.errorMap({ status: 500, body: body("api_error", "boom", "req_1") }).body.error.message).toBe("boom (request_id: req_1)");
  });

  test.each([
    ["a status with no body", { status: 503 }, 503, "unmapped"],
    ["an unknown status", { status: 418, body: "teapot" }, 500, "unmapped"],
    ["a known status with no type", { status: 429 }, 429, "rate_limit_exceeded"],
    ["an in-stream error type with no status", { body: body("overloaded_error", "busy") }, 529, "provider_overloaded"],
  ])("%s", (_name, failure, status, errorType) => {
    expect(anthropicConverter.errorMap(failure)).toMatchObject({ status, body: { error: { metadata: { error_type: errorType } } } });
  });
});
