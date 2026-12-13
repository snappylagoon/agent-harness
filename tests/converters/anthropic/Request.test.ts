import { describe, expect, test } from "bun:test";

import { anthropicConverter } from "@agent-harness/core/converters/anthropic/index";
import type { ChatRequest } from "@agent-harness/openrouter";
import { zMessagesRequest } from "@agent-harness/openrouter";

import { FixtureFile, expectValidRequest, fixtureCases, hasFixture, readFixture } from "../Support";
import { fixturePath, golden, sequentialIds } from "../WireSupport";

const DIR = import.meta.dir;
const ctx = (model: string) => ({ model: { provider: "anthropic", id: model }, policy: { requireParameters: false }, media: new Map(), ids: sequentialIds() });
const withRequest = fixtureCases("anthropic").filter((name) => hasFixture("anthropic", name, FixtureFile.RequestOpenRouter));

describe("a chat request becomes the Messages body (golden fixtures)", () => {
  test.each(withRequest)("%s", (name) => {
    const request = readFixture<ChatRequest>("anthropic", name, FixtureFile.RequestOpenRouter);
    expectValidRequest(request);
    const converted = anthropicConverter.toProviderRequest(request, ctx(request.model ?? ""));
    if (!converted.ok) {
      throw new Error(converted.error.message);
    }
    golden(fixturePath(DIR, name, "request.provider.json"), converted.value.body);
    golden(fixturePath(DIR, name, "report.json"), converted.value.report);
    // The body is also a valid `MessagesRequest` of the generated OpenRouter spec.
    expect(zMessagesRequest.safeParse(converted.value.body).success).toBe(true);
    expect(converted.value.headers).toEqual({ "anthropic-version": "2023-06-01" });
  });
});
