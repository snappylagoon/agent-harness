import { describe, expect, test } from "bun:test";

import { AI_OUTPUT_MODALITIES } from "@agent-harness/core/models/index";
import { AI_CATEGORIES, AI_SCOPES, ENDPOINT_KIND_LIST, IMPLEMENTED_ENDPOINTS, KINDS, capabilities, kindById, kindByPath, kindsOfCategory } from "@agent-harness/core";

// The 18 reserved paths of plan section 3 (docs/specs/API_SHAPE_PLAN.md).
const RESERVED_PATHS = [
  "vision/ocr",
  "vision/detections",
  "vision/segmentations",
  "vision/classifications",
  "vision/poses",
  "vision/depth",
  "vision/tracks",
  "vision/documents",
  "vision/faces",
  "video/classifications",
  "audio/diarization",
  "audio/generation",
  "audio/voices",
  "images/edits",
  "videos/extensions",
  "batches",
  "realtime",
  "moderations",
];

const implemented = KINDS.filter((row) => row.implemented);
const reservedRows = KINDS.filter((row) => !row.implemented);

describe("the kinds table", () => {
  test("ids and paths (canonical and aliases) are unique", () => {
    const ids = KINDS.map((row) => row.id);
    const paths = KINDS.flatMap((row) => row.paths);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(paths).size).toBe(paths.length);
  });

  test("every scope is ai:<category>, and the scope list adds only the wildcard", () => {
    for (const row of KINDS) expect(row.scope).toBe(`ai:${row.category}`);
    expect<readonly string[]>(AI_SCOPES).toEqual([...AI_CATEGORIES.map((category) => `ai:${category}`), "ai:*"]);
  });

  test.each(implemented.map((row) => [row.id, row] as const))("implemented kind %s has a schema and backends", (_id, row) => {
    expect(row.schema).not.toBeNull();
    expect(row.backends.length).toBeGreaterThan(0);
    expect(row.blocker).toBeNull();
  });

  test.each(reservedRows.map((row) => [row.id, row] as const))("reserved kind %s has a blocker and no backend", (_id, row) => {
    expect(row.blocker?.length ?? 0).toBeGreaterThan(0);
    expect(row.backends).toEqual([]);
  });

  test("every reserved path of the plan is present and not implemented", () => {
    for (const path of RESERVED_PATHS) expect(kindByPath(path)?.implemented).toBe(false);
  });

  test.each([
    ["image", ["openrouter"], true],
    ["video", ["openrouter"], true],
    ["speech", ["openrouter", "openai"], false],
    ["transcription", ["openrouter", "openai", "transcribe_cpp"], false],
  ])("%s is served by %p (async %p), has no blocker, and its paths are routes", (id, backends, isAsync) => {
    const row = kindById(id);
    expect(row).toMatchObject({ implemented: true, backends, async: isAsync, blocker: null });
    for (const path of row?.paths ?? []) expect(kindByPath(path)?.id).toBe(id);
  });

  test.each([
    ["systemone", "decision"],
    ["/decisions", "decision"],
    ["chat/completions", "chat"],
    ["nope/none", null],
  ])("kindByPath(%s) is %s", (path, id) => {
    expect(kindByPath(path)?.id ?? null).toBe(id);
  });

  test("kindById and kindsOfCategory read the table", () => {
    expect(kindById("rerank")?.category).toBe("retrieval");
    expect(kindById("nope")).toBeNull();
    expect(kindsOfCategory("retrieval").map((row) => row.id)).toEqual(["embedding", "rerank"]);
  });

  test("the model-card output kinds are the settings_kind of the rows, and the implemented rows' ones are among them", () => {
    const fromRows = new Set(KINDS.flatMap((row) => (row.settings_kind === null ? [] : [row.settings_kind])));
    expect(new Set<string>(AI_OUTPUT_MODALITIES)).toEqual(fromRows);
    for (const row of implemented) expect(AI_OUTPUT_MODALITIES as readonly (string | null)[]).toContain(row.settings_kind);
  });

  test("every executor endpoint is an implemented kind id, and the wired ones exclude embedding", () => {
    for (const id of ENDPOINT_KIND_LIST) expect(kindById(id)?.implemented).toBe(true);
    expect([...IMPLEMENTED_ENDPOINTS].sort()).toEqual(["chat", "decision", "extraction", "rerank"]);
  });

  test("capabilities() has one entry per row, in order, with the implemented flag", () => {
    const view = capabilities().kinds;
    expect(view.map((entry) => entry.id)).toEqual(KINDS.map((row) => row.id));
    expect(view.map((entry) => entry.implemented)).toEqual(KINDS.map((row) => row.implemented));
  });
});
