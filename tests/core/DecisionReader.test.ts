import { describe, expect, test } from "bun:test";

import { readDecisionJson, type DecisionParse } from "@agent-harness/core/decisions/index";

const object = '{"q": {"answer": true, "probability": 0.9}}';
const parsed = { q: { answer: true, probability: 0.9 } };

describe("readDecisionJson", () => {
  test.each<[string, string, Record<string, unknown>, DecisionParse]>([
    ["plain JSON", object, parsed, "json"],
    ["a json fence", `\`\`\`json\n${object}\n\`\`\``, parsed, "fence"],
    ["an untagged fence", `\`\`\`\n${object}\n\`\`\``, parsed, "fence"],
    ["an upper-case tag", `\`\`\`JSON\n${object}\n\`\`\``, parsed, "fence"],
    ["prose around a fence", `Sure.\n\`\`\`json\n${object}\n\`\`\`\nHope it helps.`, parsed, "fence"],
    ["prose then a bare object", `My answer is ${object} as asked.`, parsed, "embedded"],
    ["a think prelude then JSON", `<think>maybe {no}</think>\n${object}`, parsed, "json"],
    ["braces inside a string value", '{"q": {"note": "a } b { c", "answer": false}}', { q: { note: "a } b { c", answer: false } }, "json"],
    ["braces inside a string, embedded", 'Here: {"q": "}{"} done', { q: "}{" }, "embedded"],
  ])("%s is read", (_name, text, value, parse) => {
    expect(readDecisionJson(text)).toEqual({ ok: true, value, parse });
  });

  test.each([
    ["a trailing comma (never repaired)", '{"q": 1,}'],
    ["an array", "[1, 2]"],
    ["a scalar", "true"],
    ["an empty reply", "  \n "],
    ["truncated JSON", '{"q": {"answer": tr'],
    ["prose only", "I think yes"],
  ])("%s is refused with a reason", (_name, text) => {
    const reading = readDecisionJson(text);
    expect(reading.ok).toBe(false);
    expect(reading.ok === false && reading.reason.length > 0).toBe(true);
  });
});
