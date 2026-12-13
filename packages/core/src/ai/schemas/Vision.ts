/** Schemas, types and ports of the reserved vision kinds. No implementations: a port is what a backend will provide. */
import { z } from "zod";

import { type JobAccepted, type Port, zBox, zJobAccepted, zKeypoint, zLabel, zMask, requestOf, resultOf } from "./Common";

const assetKey = z.string().min(1);

export const zOcrRequest = requestOf({ asset: assetKey });
export const zOcrResult = resultOf({
  text: z.string(),
  pages: z
    .array(z.object({ page: z.number().int().min(1), text: z.string(), boxes: z.array(z.object({ text: z.string(), box: zBox, score: z.number().optional() })) }))
    .optional(),
});

export const zDetectionsRequest = requestOf({ asset: assetKey, candidate_labels: z.array(z.string()).optional(), threshold: z.number().min(0).max(1).optional() });
export const zDetectionsResult = resultOf({ detections: z.array(zLabel.extend({ box: zBox })) });

export const zClassificationsRequest = requestOf({ asset: assetKey, candidate_labels: z.array(z.string()).optional(), top_k: z.number().int().min(1).optional(), threshold: z.number().min(0).max(1).optional() });
export const zClassificationsResult = resultOf({ classifications: z.array(zLabel) });

export const zDepthRequest = requestOf({ asset: assetKey });
export const zDepthResult = resultOf({ depth: z.string().min(1), min: z.number().optional(), max: z.number().optional() });

export const zPosesRequest = requestOf({ asset: assetKey, threshold: z.number().min(0).max(1).optional() });
export const zPosesResult = resultOf({ poses: z.array(z.object({ score: z.number().min(0).max(1), keypoints: z.array(zKeypoint) })) });

export const zSegmentationsRequest = requestOf({ asset: assetKey, candidate_labels: z.array(z.string()).optional(), threshold: z.number().min(0).max(1).optional() });
export const zSegmentationsResult = resultOf({ segments: z.array(zLabel.extend({ mask: zMask })) });

export const zTracksRequest = requestOf({ asset: assetKey, candidate_labels: z.array(z.string()).optional(), threshold: z.number().min(0).max(1).optional() });
export const zTracksResult = resultOf({
  tracks: z.array(z.object({ track_id: z.string(), label: z.string(), frames: z.array(z.object({ time: z.number().min(0), box: zBox, score: z.number().min(0).max(1).optional() })) })),
});

export type OcrRequest = z.infer<typeof zOcrRequest>;
export type OcrResult = z.infer<typeof zOcrResult>;
export type DetectionsRequest = z.infer<typeof zDetectionsRequest>;
export type DetectionsResult = z.infer<typeof zDetectionsResult>;
export type ClassificationsRequest = z.infer<typeof zClassificationsRequest>;
export type ClassificationsResult = z.infer<typeof zClassificationsResult>;
export type DepthRequest = z.infer<typeof zDepthRequest>;
export type DepthResult = z.infer<typeof zDepthResult>;
export type PosesRequest = z.infer<typeof zPosesRequest>;
export type PosesResult = z.infer<typeof zPosesResult>;
export type SegmentationsRequest = z.infer<typeof zSegmentationsRequest>;
export type SegmentationsResult = z.infer<typeof zSegmentationsResult>;
export type TracksRequest = z.infer<typeof zTracksRequest>;
export type TracksResult = z.infer<typeof zTracksResult>;

export type OcrPort = Port<OcrRequest, OcrResult>;
export type DetectionsPort = Port<DetectionsRequest, DetectionsResult>;
export type ClassificationsPort = Port<ClassificationsRequest, ClassificationsResult>;
export type DepthPort = Port<DepthRequest, DepthResult>;
export type PosesPort = Port<PosesRequest, PosesResult>;
export type SegmentationsPort = Port<SegmentationsRequest, SegmentationsResult>;
/** A job: the port returns the accepted shape; the result is read from the job resource. */
export type TracksPort = Port<TracksRequest, JobAccepted>;

export { zJobAccepted };

/** The request schema of each vision row, by the row's `schema` string. */
export const VISION_SCHEMAS = Object.freeze({
  zOcrRequest,
  zDetectionsRequest,
  zSegmentationsRequest,
  zClassificationsRequest,
  zPosesRequest,
  zDepthRequest,
  zTracksRequest,
} as const);
