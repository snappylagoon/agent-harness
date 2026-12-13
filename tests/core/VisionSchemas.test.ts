import { describe, expect, test } from "bun:test";

import { KINDS, RESERVED_KINDS, VISION_SCHEMAS, kindById, zClassificationsRequest, zClassificationsResult, zDepthRequest, zDepthResult, zDetectionsRequest, zDetectionsResult, zOcrRequest, zOcrResult, zPosesRequest, zPosesResult, zSegmentationsRequest, zSegmentationsResult, zTracksRequest, zTracksResult } from "@agent-harness/core";
import type { ZodType } from "zod";

const request = { model: "m", assets: { a: { data: "AAAA", media_type: "image/png" } }, asset: "a" };
const result = { id: "r1", model: "m" };
const box = { top: 0, bottom: 1, left: 0, right: 1 };

const cases: ReadonlyArray<readonly [string, ZodType, ZodType, object, object]> = [
  ["ocr", zOcrRequest, zOcrResult, { text: "hi", pages: [{ page: 1, text: "hi", boxes: [{ text: "hi", box }] }] }, { text: 1 }],
  ["detection", zDetectionsRequest, zDetectionsResult, { detections: [{ label: "cat", score: 0.9, box }] }, { detections: [{ label: "cat", score: 2, box }] }],
  ["segmentation", zSegmentationsRequest, zSegmentationsResult, { segments: [{ label: "cat", score: 0.9, mask: "AAAA" }] }, { segments: [{ label: "cat", score: 0.9 }] }],
  ["classification", zClassificationsRequest, zClassificationsResult, { classifications: [{ label: "cat", score: 0.9 }] }, { classifications: [{ label: "cat" }] }],
  ["pose", zPosesRequest, zPosesResult, { poses: [{ score: 0.5, keypoints: [{ label: "nose", x: 1, y: 2, score: 0.5 }] }] }, { poses: [{ score: 0.5, keypoints: [{ label: "nose" }] }] }],
  ["depth", zDepthRequest, zDepthResult, { depth: "AAAA", min: 0, max: 1 }, { depth: 5 }],
  ["track", zTracksRequest, zTracksResult, { tracks: [{ track_id: "t1", label: "car", frames: [{ time: 0.5, box, score: 0.8 }] }] }, { tracks: [{ track_id: "t1", label: "car", frames: [{ time: -1, box }] }] }],
];

describe("vision kind schemas", () => {
  test.each(cases)("%s: valid request and result parse, malformed ones do not", (_id, reqSchema, resSchema, resultFields, badFields) => {
    expect(reqSchema.safeParse(request).success).toBe(true);
    expect(reqSchema.safeParse({ ...request, assets: undefined }).success).toBe(false);
    expect(resSchema.safeParse({ ...result, ...resultFields }).success).toBe(true);
    expect(resSchema.safeParse({ ...result, ...badFields }).success).toBe(false);
  });

  test("exactly the seven vision rows name a schema, and it is a key of VISION_SCHEMAS", () => {
    const withSchema = RESERVED_KINDS.filter((row) => row.schema !== null);
    const ids = cases.map(([id]) => id);
    expect(withSchema.map((row) => row.id).sort()).toEqual([...ids].sort());
    for (const id of ids) expect(Object.keys(VISION_SCHEMAS)).toContain(kindById(id)?.schema ?? "");
    expect(KINDS.length).toBeGreaterThan(0);
  });
});
