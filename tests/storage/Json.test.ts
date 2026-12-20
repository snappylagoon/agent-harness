import { expect, test } from "bun:test";
import { decodeJson, encodeJson } from "@agent-harness/storage";

test("the storage JSON codec revives nested tags, including escaped keys from older encoders", () => {
  const date = new Date("2026-01-01T00:00:00.000Z");
  const payload = { date, bytes: Uint8Array.of(0, 127, 255), literal: { $date: "literal", other: true } };
  expect(decodeJson(encodeJson(payload))).toEqual(payload);
  expect(decodeJson('{"\\u0024date":"2026-01-01T00:00:00.000Z"}')).toEqual(date);
});
