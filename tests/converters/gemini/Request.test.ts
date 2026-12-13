import { existsSync, readFileSync } from "node:fs";

import { describe, expect, test } from "bun:test";
import { geminiConverter } from "@agent-harness/core/converters/gemini/index";
import type { ChatRequest } from "@agent-harness/core/converters/Converter";
import * as z from "zod";

import { FixtureFile, expectValidRequest, fixtureCases, hasFixture, readFixture } from "../Support";
import { fixturePath, golden, sequentialIds } from "../WireSupport";

const DIR = import.meta.dir;

/** The shape of a `generateContent` body, strict: a key Google does not know is a failure here before it is a 400 there. */
const zPart = z.strictObject({
  text: z.string().optional(),
  thought: z.boolean().optional(),
  thoughtSignature: z.string().optional(),
  inlineData: z.strictObject({ mimeType: z.string(), data: z.string() }).optional(),
  fileData: z.strictObject({ mimeType: z.string().optional(), fileUri: z.string() }).optional(),
  functionCall: z.strictObject({ id: z.string().optional(), name: z.string(), args: z.record(z.string(), z.unknown()) }).optional(),
  functionResponse: z.strictObject({ id: z.string().optional(), name: z.string(), response: z.record(z.string(), z.unknown()) }).optional(),
});
const zBody = z.strictObject({
  contents: z.array(z.strictObject({ role: z.enum(["user", "model"]), parts: z.array(zPart).min(1) })).min(1),
  systemInstruction: z.strictObject({ parts: z.array(z.strictObject({ text: z.string() })) }).optional(),
  tools: z.array(z.strictObject({ functionDeclarations: z.array(z.strictObject({ name: z.string(), description: z.string().optional(), parametersJsonSchema: z.unknown().optional() })) })).optional(),
  toolConfig: z.strictObject({ functionCallingConfig: z.strictObject({ mode: z.enum(["AUTO", "ANY", "NONE", "VALIDATED"]), allowedFunctionNames: z.array(z.string()).optional() }) }).optional(),
  generationConfig: z
    .strictObject({
      maxOutputTokens: z.number().int(),
      temperature: z.number().min(0).max(2),
      topP: z.number(),
      topK: z.number(),
      seed: z.number(),
      frequencyPenalty: z.number(),
      presencePenalty: z.number(),
      stopSequences: z.array(z.string()).max(5),
      responseLogprobs: z.boolean(),
      logprobs: z.number().int().min(1).max(20),
      responseMimeType: z.string(),
      responseJsonSchema: z.unknown(),
      thinkingConfig: z.strictObject({ includeThoughts: z.boolean(), thinkingBudget: z.number().int(), thinkingLevel: z.enum(["MINIMAL", "LOW", "MEDIUM", "HIGH", "XHIGH"]) }).partial(),
    })
    .partial()
    .optional(),
  safetySettings: z.array(z.unknown()).optional(),
  serviceTier: z.enum(["standard", "flex", "priority"]).optional(),
  cachedContent: z.string().optional(),
});

const mediaOf = (name: string): ReadonlyMap<string, { mediaType: string; base64: string }> => {
  const path = fixturePath(DIR, name, "media.json");
  return existsSync(path) ? new Map(Object.entries(JSON.parse(readFileSync(path, "utf8")) as Record<string, { mediaType: string; base64: string }>)) : new Map();
};

describe("a chat request becomes the generateContent body (golden fixtures)", () => {
  test.each(fixtureCases("gemini").filter((name) => hasFixture("gemini", name, FixtureFile.RequestOpenRouter)))("%s", (name) => {
    const request = readFixture<ChatRequest>("gemini", name, FixtureFile.RequestOpenRouter);
    expectValidRequest(request);
    const context = { model: { provider: "google", id: request.model ?? "" }, policy: { requireParameters: false }, media: mediaOf(name), ids: sequentialIds() };
    const converted = geminiConverter.toProviderRequest(request, context);
    if (!converted.ok) {
      throw new Error(converted.error.message);
    }
    golden(fixturePath(DIR, name, FixtureFile.RequestProvider), converted.value.body);
    golden(fixturePath(DIR, name, FixtureFile.Report), converted.value.report);
    expect(zBody.safeParse(converted.value.body).success, JSON.stringify(zBody.safeParse(converted.value.body).error?.issues)).toBe(true);
  });
});
