import { describe, expect, test } from "bun:test";

import { SessionConfigSchema } from "@agent-harness/sessions/records/Settings";
import { FILES_DEFAULTS, filesAllow, filesPolicy } from "@agent-harness/sessions/SettingsLadder";

const type = (files: object) => SessionConfigSchema.parse({ files });

describe("the files settings only narrow", () => {
  test.each([
    ["no layer: the code defaults", {}, undefined, FILES_DEFAULTS],
    ["a type narrows a number", { maxBytes: 1000, maxPerSession: 3 }, undefined, { ...FILES_DEFAULTS, maxBytes: 1000, maxPerSession: 3 }],
    ["a type cannot raise a number", { maxBytes: 99_999_999_999, maxPerSession: 500 }, undefined, FILES_DEFAULTS],
    ["a call narrows the type", { maxBytes: 1000 }, { maxBytes: 10 }, { ...FILES_DEFAULTS, maxBytes: 10 }],
    ["a call cannot raise the type", { maxBytes: 1000 }, { maxBytes: 5000 }, { ...FILES_DEFAULTS, maxBytes: 1000 }],
    ["a type turns ingest off", { ingest: false }, undefined, { ...FILES_DEFAULTS, ingest: false }],
    ["a call turns it off", {}, { ingest: false }, { ...FILES_DEFAULTS, ingest: false }],
    ["a call cannot turn it back on", { ingest: false }, { ingest: true }, { ...FILES_DEFAULTS, ingest: false }],
    ["a type narrows the types", { allowedTypes: ["image/*"] }, undefined, { ...FILES_DEFAULTS, allowedTypes: ["image/*"] }],
    ["a call narrows a prefix to a type", { allowedTypes: ["image/*"] }, { allowedTypes: ["image/png", "text/plain"] }, { ...FILES_DEFAULTS, allowedTypes: ["image/png"] }],
    ["a call cannot widen the types", { allowedTypes: ["image/png"] }, { allowedTypes: ["image/*"] }, { ...FILES_DEFAULTS, allowedTypes: ["image/png"] }],
  ])("%s", (_name, typeLayer, call, expected) => {
    expect(filesPolicy(type(typeLayer), call)).toEqual(expected);
  });

  test.each([
    ["everything by default", null, "application/pdf", true],
    ["a prefix", ["image/*"], "image/webp", true],
    ["outside the prefix", ["image/*"], "text/plain", false],
    ["an exact type with a parameter", ["text/plain"], "text/plain; charset=utf-8", true],
    ["an empty list allows nothing", [], "image/png", false],
  ])("allowed types: %s", (_name, allowedTypes, mediaType, ok) => {
    expect(filesAllow({ ...FILES_DEFAULTS, allowedTypes }, mediaType)).toBe(ok);
  });
});
