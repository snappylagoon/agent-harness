import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Script } from "@agent-harness/client-sdk/testing";

import { SERVER, cli } from "./Support";
import { GROUPS, ROWS } from "./rows/All";
import { file, session } from "./rows/Row";

// The rows live in tests/cli/rows/<Group>.rows.ts, one file per command group; All.ts gathers them.

describe("the rows", () => {
  test("every row name is unique", () => {
    const names = ROWS.map((row) => row.name);
    expect(names.filter((name, i) => names.indexOf(name) !== i)).toEqual([]);
  });

  test.each(Object.keys(GROUPS))("the rows file of %s exists", (group) => {
    expect(existsSync(join(import.meta.dir, "rows", `${group}.rows.ts`))).toBe(true);
  });
});

describe("each command asks the server and prints", () => {
  test.each(ROWS.filter((row) => row.declined !== true))("$name", async (row) => {
    const human = await cli([...row.argv, ...SERVER], { script: row.script });
    expect(human.err.replace(/^more: .*$/m, "")).not.toContain("error");
    expect(human.code).toBe(0);
    for (const text of row.human) {
      expect(human.out).toContain(text);
    }
    expect(human.fake.calls[0]!.method).toBe(row.method);
    expect(human.fake.calls[0]!.params).toEqual(row.params);

    const json = await cli([...row.argv, ...SERVER, "--json"], { script: row.script });
    expect(json.code).toBe(0);
    expect(json.json()).toMatchObject(row.json);
  });
});

describe("a declined confirm is a usage error and makes no call", () => {
  test.each(ROWS.filter((row) => row.declined === true))("$name", async (row) => {
    const run = await cli([...row.argv, ...SERVER], { script: row.script, ...(row.stdin === undefined ? {} : { stdin: [...row.stdin] }) });
    expect(run.code).toBe(row.code ?? 2);
    expect(run.fake.calls).toEqual([]);
  });
});

describe("commands with their own logic", () => {
  test("doctor exits 1 when something required is missing, and says what", async () => {
    const report = (missing: string[]) => ({ "config.doctor": { seams: [{ key: "storage", provider: "libsql", required: true }], missing, embedding: { mode: "none", model: null, dimensions: null, judge: null }, storage: { kind: "libsql", concurrentUnits: true }, files: { kind: "local", limits: {}, ingest: { extractors: [], byState: {}, failures: [] }, collectorEverySeconds: null }, models: { count: 3, unpriced: 1 }, prompts: [], warnings: ["no embedding"] } });
    const bad = await cli(["doctor", ...SERVER], { script: report(["models"]) });
    expect(bad.code).toBe(1);
    expect(bad.out).toContain("missing: models");
    expect(bad.out).toContain("warning: no embedding");
    expect((await cli(["doctor", ...SERVER], { script: report([]) })).code).toBe(0);
  });

  test("sessions rm asks first, and not deleting is not an error of the server", async () => {
    const script: Script = { "sessions.delete": { deleted: true, forksDetached: 0 } };
    const no = await cli(["sessions", "rm", "ses_1", ...SERVER], { script, stdin: ["n"] });
    expect(no.code).toBe(2);
    expect(no.fake.calls).toEqual([]);
    expect((await cli(["sessions", "rm", "ses_1", ...SERVER], { script, stdin: ["y"] })).fake.calls).toHaveLength(1);
  });

  test("sessions show --transcript lists the message ids a branch needs", async () => {
    const script: Script = {
      "sessions.get": { session, head: null, turnCount: 1 },
      "sessions.transcript": { timeline: {}, nextCursor: null, items: [{ turn: { id: "trn_1", depth: 1, state: "final_answer" }, messages: [{ id: "msg_1", message: { role: "user", content: [{ kind: "text", text: "hello" }] } }], toolCalls: [] }] },
    };
    const { out } = await cli(["sessions", "show", "ses_1", "--transcript", ...SERVER], { script });
    expect(out).toContain("[msg_1] user: hello");
  });

  test("attach makes a session, uploads the bytes with their media type, and --wait polls the ingest", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agha-"));
    const path = join(dir, "notes.md");
    writeFileSync(path, "# notes");
    let polls = 0;
    const script: Script = {
      "sessions.create": { session, timeline: {}, created: true },
      "files.attach": { ...file, name: "notes.md", ingestState: "pending" },
      "files.get": () => ({ ...file, ingestState: ++polls < 2 ? "extracting" : "ready" }),
    };
    const { code, out, err, fake } = await cli(["attach", path, "--wait", ...SERVER], { script });
    expect(code).toBe(0);
    expect(fake.calls.map((c) => c.method)).toEqual(["sessions.create", "files.attach", "files.get", "files.get"]);
    expect(fake.calls[1]).toMatchObject({ params: { session_id: "ses_1", name: "notes.md" }, contentType: "text/markdown" });
    expect(out).toContain("attached notes.md");
    expect(err).toContain("ingest ready");
  });

  test("files read --out saves the bytes", async () => {
    const out = join(mkdtempSync(join(tmpdir(), "agha-")), "got.bin");
    const script: Script = { "files.read": { body: new Uint8Array([1, 2, 3]), contentType: "application/octet-stream", status: 200 } };
    const { code } = await cli(["files", "read", "fil_1", "--out", out, ...SERVER], { script });
    expect(code).toBe(0);
    expect([...readFileSync(out)]).toEqual([1, 2, 3]);
  });

  test("plugin-data file get --out saves the bytes", async () => {
    const out = join(mkdtempSync(join(tmpdir(), "agha-")), "got.bin");
    const script: Script = { "plugin_data.files.get": { body: new Uint8Array([4, 5]), contentType: "image/png", status: 206 } };
    const { code, fake } = await cli(["plugin-data", "file", "get", "notes", "note", "rec_1", "photo", "--out", out, "--range", "bytes=0-1", ...SERVER], { script });
    expect(code).toBe(0);
    expect(fake.calls[0]!.params).toEqual({ plugin: "notes", collection: "note", id: "rec_1", field: "photo" });
    expect([...readFileSync(out)]).toEqual([4, 5]);
  });

  test("approvals answer needs --approve or --deny, and a known duration", async () => {
    for (const argv of [["approvals", "answer", "s", "a"], ["approvals", "answer", "s", "a", "--approve", "--deny"], ["approvals", "answer", "s", "a", "--approve", "--duration", "forever"]]) {
      expect((await cli([...argv, ...SERVER])).code).toBe(2);
    }
  });
});
