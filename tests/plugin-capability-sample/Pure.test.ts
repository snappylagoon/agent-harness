import { describe, expect, test } from "bun:test";

import { parsePluginCollection } from "@agent-harness/core";
import {
  SAMPLE_CAPABILITIES,
  SampleIds,
  SamplePlugin,
  SampleSecret,
  runSampleTool,
  sampleNotesManifest,
  sampleScrub,
  sampleToolRows,
  type SampleNoteRecord,
} from "../../packages/plugin-capability-sample/src/index";

const TOKEN = "acme_tok_AAAAAAAAAAAAAAAA";
const AWS_KEY_ID = "AKIAIOSFODNN7EXAMPLE";

describe("sampleScrub", () => {
  test.each([
    ["S1 one token", `key ${TOKEN} end`, { text: `key ${SampleSecret.Replacement} end`, hits: 1 }],
    ["S2 token and AWS key id: only the token is this plugin's", `${TOKEN} ${AWS_KEY_ID}`, { text: `${SampleSecret.Replacement} ${AWS_KEY_ID}`, hits: 1 }],
    ["S3 none", "nothing secret here", null],
    ["token too short", "acme_tok_short", null],
    ["two tokens", `${TOKEN} and acme_tok_BBBBBBBBBBBBBBBB1`, { text: `${SampleSecret.Replacement} and ${SampleSecret.Replacement}`, hits: 2 }],
  ])("%s", (_name, input, expected) => {
    expect(sampleScrub(input)).toEqual(expected);
  });

  test("the token is gone from the output", () => {
    expect(JSON.stringify(sampleScrub(TOKEN))).not.toContain("acme_tok_A");
  });

  test("a non-string input does not throw", () => {
    expect(sampleScrub(undefined as unknown as string)).toBeNull();
  });
});

describe("sampleNotesManifest", () => {
  test("parses with parsePluginCollection", () => {
    const parsed = parsePluginCollection(sampleNotesManifest(), SamplePlugin.Name);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.manifest.name).toBe(SampleIds.Collection);
      expect(parsed.manifest.scopes).toEqual(["session", "user"]);
      expect(parsed.manifest.api).toBe("none");
      expect(parsed.manifest.limits?.max_rows).toBe(100);
    }
  });
});

describe("runSampleTool", () => {
  const memory = () => {
    const rows: SampleNoteRecord[] = [];
    return { rows, store: { put: (r: SampleNoteRecord) => (rows.push(r), { id: `n${rows.length}` }) } };
  };

  test("stores one record and returns its id", async () => {
    const { rows, store } = memory();
    expect(await runSampleTool({ text: "hello" }, store)).toEqual({ ok: true, id: "n1" });
    expect(rows).toEqual([{ text: "hello", scrubbed: false }]);
  });

  test.each([[undefined], [null], ["x"], [{}], [{ text: 1 }], [{ text: "  " }]])("rejects bad input %p", async (input) => {
    const { rows, store } = memory();
    const result = await runSampleTool(input, store);
    expect(result.ok).toBe(false);
    expect(rows).toEqual([]);
  });

  test("a store that throws gives an error result", async () => {
    const result = await runSampleTool({ text: "a" }, { put: () => { throw new Error("quota"); } });
    expect(result.ok).toBe(false);
  });
});

describe("sampleToolRows", () => {
  test("one write row with no skill", () => {
    expect(sampleToolRows()).toEqual([expect.objectContaining({ name: "sample_note", access: "write", skill: null })]);
  });
});

describe("names", () => {
  test("the capability list is the four sample entries", () => {
    expect(SAMPLE_CAPABILITIES).toEqual(["hooks_gate", "turn_tools", "events_publish", "events_subscribe:plugin.capability-sample.*"]);
  });
});
