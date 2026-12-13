import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { converseRequest } from "@agent-harness/core/bindings/bedrock/Converse";
import { toChatRequest } from "@agent-harness/core/converters/Chat";
import { BEDROCK_CONVERTER_ID, createBedrockConverter } from "@agent-harness/core/converters/bedrock/index";
import { isAiCallError } from "@agent-harness/core/generation/Result";

import { CASES } from "./Cases";

// A session in flight has a cached prefix; a request that changes by one byte starts it over. Each fixture is the body the
// Converse request map built for the case before the converter replaced it; the converter must build the same bytes.

const bytesAsBase64 = (_key: string, value: unknown): unknown => (value instanceof Uint8Array ? { $bytes: Buffer.from(value).toString("base64") } : value);
const fixture = (name: string): string => readFileSync(join(import.meta.dir, "fixtures", `${name}.json`), "utf8");
const ctx = (modelId: string) => ({ model: { provider: BEDROCK_CONVERTER_ID, id: modelId }, policy: { requireParameters: false }, media: new Map(), ids: { next: (prefix: string) => prefix } });

describe("the main chat request, byte for byte", () => {
  test.each(Object.keys(CASES))("%s", (name) => {
    const context = CASES[name]!;
    const chat = toChatRequest(context);
    expect(chat.ok).toBe(true);
    if (!chat.ok) {
      return;
    }
    const converted = createBedrockConverter().toProviderRequest(chat.value, ctx(context.settings.modelId));
    expect(converted.ok).toBe(true);
    if (!converted.ok) {
      return;
    }
    expect(JSON.stringify(converted.value.body, bytesAsBase64, 2) + "\n").toBe(fixture(name));
    expect(converted.value.report).toEqual({ dropped: [], emulated: [], adjusted: [] });
  });

  test("the binding's request map is the converter's", () => {
    for (const [name, context] of Object.entries(CASES)) {
      const request = converseRequest(context);
      expect(isAiCallError(request) ? "error" : JSON.stringify(request, bytesAsBase64, 2) + "\n", name).toBe(fixture(name));
    }
  });
});
