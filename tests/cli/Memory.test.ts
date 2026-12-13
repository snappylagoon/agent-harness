import { describe, expect, test } from "bun:test";

import type { Script } from "@agent-harness/client-sdk/testing";

import { SERVER, cli } from "./Support";
import { fact } from "./rows/Row";

const imported = { "memory.facts.import": ((params: { items: { external_key: string }[] }) => ({ items: params.items.map((i) => ({ externalKey: i.external_key, memory: fact, created: true })) })) as never } as Script;
const item = (i: number) => ({ external_key: `k${i}`, kind: "fact", statement: `s${i}` });

describe("memory import", () => {
  test("sends 501 items in two calls of at most 500", async () => {
    const body = JSON.stringify(Array.from({ length: 501 }, (_, i) => item(i)));
    const ran = await cli(["memory", "import", "ses_1", "-", "--timeline", "tl_1", ...SERVER], { script: imported, stdin: [body] });
    expect(ran.code).toBe(0);
    expect(ran.fake.calls.map((c) => (c.params as { items: unknown[] }).items.length)).toEqual([500, 1]);
    expect((ran.fake.calls[0]!.params as { timeline_id: string }).timeline_id).toBe("tl_1");
    expect(ran.out).toContain("imported 501 (created 501, existing 0)");
  });

  test("takes the rows of memory export --all as JSON lines", async () => {
    const lines = [{ memory: fact, history: [] }].map((row) => JSON.stringify(row));
    const ran = await cli(["memory", "import", "ses_2", "-", ...SERVER], { script: imported, stdin: lines });
    expect(ran.code).toBe(0);
    expect(ran.fake.calls[0]!.params).toEqual({ session_id: "ses_2", items: [{ external_key: "mem_1", kind: "fact", statement: "likes tea", tags: ["drink"], created_at: "2026-12-02T09:00:00.000Z" }] });
  });

  test("names the item that is wrong", async () => {
    const ran = await cli(["memory", "import", "ses_1", "-", ...SERVER], { script: imported, stdin: [JSON.stringify([item(0), { kind: "fact", statement: "x" }])] });
    expect(ran.code).toBe(2);
    expect(ran.err).toContain("item 1: external_key is missing");
    expect(ran.fake.calls).toEqual([]);
  });
});

describe("memory add and edit", () => {
  test("add - reads the statement from standard input", async () => {
    const ran = await cli(["memory", "add", "ses_1", "-", ...SERVER], { script: { "memory.facts.add": { memory: fact } }, stdin: ["likes tea"] });
    expect(ran.code).toBe(0);
    expect(ran.fake.calls[0]!.params).toMatchObject({ statement: "likes tea" });
  });

  test("edit --clear-tags with --tag is a usage error", async () => {
    const ran = await cli(["memory", "edit", "mem_1", "--clear-tags", "--tag", "a", ...SERVER], { script: {} });
    expect(ran.code).toBe(2);
    expect(ran.fake.calls).toEqual([]);
  });
});

describe("memory tag", () => {
  test.each([
    ["neither", ["memory", "tag"]],
    ["tags without sessions", ["memory", "tag", "--tag", "a"]],
    ["sessions without tags", ["memory", "tag", "ses_1"]],
    ["both", ["memory", "tag", "--tag", "a", "--from", "-", "ses_1"]],
  ])("usage error: %s", async (_name, argv) => {
    const ran = await cli([...argv, ...SERVER], { script: {}, stdin: ["{}"] });
    expect(ran.code).toBe(2);
    expect(ran.fake.calls).toEqual([]);
  });

  test("--from - sends the map as given", async () => {
    const ran = await cli(["memory", "tag", "--from", "-", ...SERVER], { script: { "memory.admin.tag": { sessions: 1, memories: 1 } }, stdin: ['{"ses_1":["a"]}'] });
    expect(ran.fake.calls[0]!.params).toEqual({ tags: { ses_1: ["a"] } });
  });
});

describe("memory export --all", () => {
  test("follows the cursor and prints one line per fact", async () => {
    const pages = [
      { items: [{ memory: fact, history: [] }], nextCursor: "c1" },
      { items: [{ memory: { ...fact, id: "mem_2" }, history: [] }], nextCursor: null },
    ];
    let n = 0;
    const ran = await cli(["memory", "export", "--all", "--limit", "1", ...SERVER], { script: { "memory.admin.export": (() => pages[n++]) as never } });
    expect(ran.code).toBe(0);
    expect(ran.fake.calls).toHaveLength(2);
    expect(ran.fake.calls[1]!.params).toMatchObject({ cursor: "c1", limit: 1 });
    const lines = ran.out.trim().split("\n").map((l) => JSON.parse(l) as { memory: { id: string } });
    expect(lines.map((l) => l.memory.id)).toEqual(["mem_1", "mem_2"]);
  });
});
