import { describe, expect, test } from "bun:test";

import { merged } from "@agent-harness/core/Base";
import { ManualClock, SystemClock } from "@agent-harness/core/Clock";
import { AiCallErrorSchema } from "@agent-harness/core/Errors";
import { countingIds, newId } from "@agent-harness/core/Ids";
import {
  MAX_MODEL_TAGS,
  MAX_TAGS,
  checkedTags,
  mergedTags,
  modelTags,
  normalTag,
  normalTags,
  repoTag,
  tagsMatch,
} from "@agent-harness/core/MemoryTags";
import { AiMessageSchema, AiRole } from "@agent-harness/core/Messages";
import { COUNTS, count, span, traceId } from "@agent-harness/core/Tracing";

describe("ids", () => {
  test("newId is a dashed UUID and never repeats", () => {
    expect(newId()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(newId()).not.toBe(newId());
  });

  test("countingIds counts from one under its prefix", () => {
    const ids = countingIds("m");
    expect([ids(), ids(), ids()]).toEqual(["m-1", "m-2", "m-3"]);
  });
});

describe("clock", () => {
  test("a manual clock advances by what is slept, and records each wait", async () => {
    const clock = new ManualClock(new Date(Date.UTC(2026, 0, 1)));
    await clock.sleep(1);
    await clock.sleep(2.5);
    expect(clock.sleeps).toEqual([1, 2.5]);
    expect(clock.now().toISOString()).toBe("2026-01-01T00:00:03.500Z");
  });

  test("the system clock reads real time", () => {
    expect(Math.abs(new SystemClock().now().getTime() - Date.now())).toBeLessThan(1000);
  });
});

describe("AiCallError", () => {
  test("states retryable, refuses an empty code, and holds a partial message", () => {
    expect(AiCallErrorSchema.safeParse({ kind: "transport", code: "", message: "m", retryable: true }).success).toBe(false);
    expect(AiCallErrorSchema.safeParse({ kind: "transport", code: "c", message: "m" }).success).toBe(false);
    expect(AiCallErrorSchema.safeParse({ kind: "weird", code: "c", message: "m", retryable: true }).success).toBe(false);
    const partial = AiMessageSchema.parse({ role: AiRole.ASSISTANT, content: [{ kind: "text", text: "so far" }] });
    const error = AiCallErrorSchema.parse({ kind: "canceled", code: "canceled", message: "m", retryable: false, partial });
    expect(error.partial?.role).toBe(AiRole.ASSISTANT);
    expect(AiCallErrorSchema.parse({ kind: "throttle", code: "c", message: "m", retryable: true }).partial).toBeNull();
  });
});

describe("memory tags", () => {
  test("normalises, rejects non-tags, de-duplicates and sorts", () => {
    expect(normalTag("  Foo/Bar ")).toBe("foo/bar");
    expect(normalTag("-no")).toBeNull();
    expect(normalTag("x".repeat(65))).toBeNull();
    expect(normalTags(["b", "A", "a", "!!"])).toEqual(["a", "b"]);
  });

  test("past the limit the repo tags are kept first", () => {
    const tags = [...Array.from({ length: 12 }, (_, i) => `a${String(i).padStart(2, "0")}`), "repo:o/n"];
    const kept = normalTags(tags);
    expect(kept).toHaveLength(MAX_TAGS);
    expect(kept).toContain("repo:o/n");
  });

  test("a person is told: checkedTags names the first bad tag and refuses too many", () => {
    expect(() => checkedTags(["ok", "!bad"])).toThrow("'!bad' is not a tag");
    expect(() => checkedTags(Array.from({ length: 13 }, (_, i) => `t${i}`))).toThrow("at most 12 tags");
    expect(checkedTags(["B", "a", "b"])).toEqual(["a", "b"]);
  });

  test("a model never writes repo: and proposes at most five", () => {
    expect(modelTags(["repo:o/n", "REPO:x/y", "a"])).toEqual(["a"]);
    expect(modelTags(["a", "b", "c", "d", "e", "f", "g"])).toHaveLength(MAX_MODEL_TAGS);
  });

  test("merges, builds repo tags from clone URLs and matches filters", () => {
    expect(mergedTags(["b"], ["a", "b"])).toEqual(["a", "b"]);
    expect(repoTag("https://github.com/Owner/Name.git")).toBe("repo:owner/name");
    expect(repoTag("git@github.com:Owner/Name.git")).toBe("repo:owner/name");
    expect(repoTag("https://github.com/onlyowner")).toBeNull();
    expect(tagsMatch(["a", "b"], [])).toBe(true);
    expect(tagsMatch(["a", "b"], ["a", "z"])).toBe(true);
    expect(tagsMatch(["a", "b"], ["a", "z"], "all")).toBe(false);
    expect(tagsMatch(["a", "b"], ["a", "b"], "all")).toBe(true);
  });
});

describe("merged", () => {
  test("a layer inherits what it leaves out and overrides what it sets", () => {
    const base = { a: 1, b: 2, headers: { x: "1", y: "2" }, budget: { tokens: 10, effort: "low" } };
    const result = merged(
      base,
      { b: 3, headers: { y: "9" } as never, budget: { tokens: 20 } as never },
      { mergesKeys: ["headers"], groups: { budget: {} } },
    );
    expect(result).toEqual({ a: 1, b: 3, headers: { x: "1", y: "9" }, budget: { tokens: 20, effort: "low" } });
    expect(merged(base, { a: undefined })).toEqual(base);
  });
});

describe("tracing", () => {
  test("a span runs its block, returns the value, and rethrows what it throws", async () => {
    expect(await span("t", { k: "v", skip: null }, (current) => {
      current.set("a", 1);
      return 7;
    })).toBe(7);
    await expect(span("t", null, () => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
    expect(traceId()).toBeNull();
  });

  test("count tallies by name and never throws", () => {
    count("probe.count");
    count("probe.count", { k: "v" });
    expect(COUNTS["probe.count"]).toBe(2);
  });
});
