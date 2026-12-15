/** The contract between the host and an engine's in-page driver script: requests, results, capabilities. Engine-neutral; no tool surface. */
import { z } from "zod";
import { fromWire, toWire } from "./case/Case";
import { BROWSER_CONTROLLER_LIMITS, BrowserRefusalCode, BrowserUncertainCode } from "./BrowserAutomation";

export const BrowserDriverActionKind = { Click: "click", Hover: "hover", Type: "type", Fill: "fill", Select: "select", Check: "check", Press: "press", Scroll: "scroll", Drag: "drag", Upload: "upload", Focus: "focus", Wait: "wait" } as const;
export type BrowserDriverActionKind = typeof BrowserDriverActionKind[keyof typeof BrowserDriverActionKind];
/** The kinds that carry `text` (typed text, option value or key name). */
export const BROWSER_DRIVER_TEXT_KINDS: readonly BrowserDriverActionKind[] = [BrowserDriverActionKind.Type, BrowserDriverActionKind.Fill, BrowserDriverActionKind.Select, BrowserDriverActionKind.Press];

export const EngineCapability = { TrustedInput: "trusted_input", AxTree: "ax_tree", CrossOriginFrames: "cross_origin_frames", NetworkObserve: "network_observe", Dialogs: "dialogs", Downloads: "downloads", FileUpload: "file_upload", Screenshot: "screenshot" } as const;
export type EngineCapability = typeof EngineCapability[keyof typeof EngineCapability];
export type EngineCapabilities = Readonly<Record<EngineCapability, boolean>>;
export const EngineCapabilitiesWireSchema = z.strictObject(Object.fromEntries(Object.values(EngineCapability).map(flag => [flag, z.boolean()])) as Record<EngineCapability, z.ZodBoolean>);

export const BrowserDriverStatus = { Ok: "ok", Refused: "refused", Uncertain: "uncertain" } as const;
/** Script-side failure codes; each maps to exactly one receipt code (`BROWSER_DRIVER_RESULT_CODE_MAP`). */
export const BrowserDriverResultCode = { StaleElement: "stale_element", NotFound: "not_found", Detached: "detached", NotVisible: "not_visible", NotEnabled: "not_enabled", Occluded: "occluded", NotStable: "not_stable", UnsupportedKind: "unsupported_kind", InvalidRequest: "invalid_request", Timeout: "timeout", OutcomeUnknown: "outcome_unknown", Cancelled: "cancelled" } as const;
export type BrowserDriverResultCode = typeof BrowserDriverResultCode[keyof typeof BrowserDriverResultCode];
export type BrowserDriverReceiptCode = { readonly kind: typeof BrowserDriverStatus.Refused; readonly code: typeof BrowserRefusalCode[keyof typeof BrowserRefusalCode] } | { readonly kind: typeof BrowserDriverStatus.Uncertain; readonly code: typeof BrowserUncertainCode[keyof typeof BrowserUncertainCode] };
const refused = (code: typeof BrowserRefusalCode[keyof typeof BrowserRefusalCode]): BrowserDriverReceiptCode => ({ kind: BrowserDriverStatus.Refused, code });
const uncertain = (code: typeof BrowserUncertainCode[keyof typeof BrowserUncertainCode]): BrowserDriverReceiptCode => ({ kind: BrowserDriverStatus.Uncertain, code });
export const BROWSER_DRIVER_RESULT_CODE_MAP: Readonly<Record<BrowserDriverResultCode, BrowserDriverReceiptCode>> = {
  [BrowserDriverResultCode.StaleElement]: refused(BrowserRefusalCode.StaleElement),
  [BrowserDriverResultCode.NotFound]: refused(BrowserRefusalCode.StaleElement),
  [BrowserDriverResultCode.Detached]: refused(BrowserRefusalCode.StaleElement),
  [BrowserDriverResultCode.NotVisible]: refused(BrowserRefusalCode.NotActionable),
  [BrowserDriverResultCode.NotEnabled]: refused(BrowserRefusalCode.NotActionable),
  [BrowserDriverResultCode.Occluded]: refused(BrowserRefusalCode.Occluded),
  [BrowserDriverResultCode.NotStable]: refused(BrowserRefusalCode.NotStable),
  [BrowserDriverResultCode.UnsupportedKind]: refused(BrowserRefusalCode.UnsupportedTarget),
  [BrowserDriverResultCode.InvalidRequest]: refused(BrowserRefusalCode.InvalidRequest),
  [BrowserDriverResultCode.Timeout]: uncertain(BrowserUncertainCode.MutationOutcomeUnknown),
  [BrowserDriverResultCode.OutcomeUnknown]: uncertain(BrowserUncertainCode.MutationOutcomeUnknown),
  [BrowserDriverResultCode.Cancelled]: uncertain(BrowserUncertainCode.CancelledAfterDispatch),
};
export function browserDriverResultToReceiptCode(code: BrowserDriverResultCode): BrowserDriverReceiptCode { return BROWSER_DRIVER_RESULT_CODE_MAP[code]; }

const ref = z.string().min(1).max(256).regex(/^[^\x00-\x20\x7f]+$/);
const point = z.strictObject({ x: z.number().finite(), y: z.number().finite() });
export interface BrowserDriverPoint { readonly x: number; readonly y: number }
export interface BrowserDriverSnapshotRequest { readonly maxNodes: number; readonly maxTextChars: number; readonly interactiveOnly: boolean; readonly scopeRef: string | null }
export const BrowserDriverSnapshotRequestWireSchema = z.strictObject({ max_nodes: z.number().int().min(1).max(BROWSER_CONTROLLER_LIMITS.snapshotNodes), max_text_chars: z.number().int().min(1).max(BROWSER_CONTROLLER_LIMITS.snapshotTextChars), interactive_only: z.boolean(), scope_ref: ref.nullable() });
export interface BrowserDriverActRequest { readonly kind: BrowserDriverActionKind; readonly ref: string; readonly text: string | null; readonly deadlineMs: number; readonly interior: BrowserDriverPoint | null }
export const BrowserDriverActRequestWireSchema = z.strictObject({ kind: z.enum(BrowserDriverActionKind), ref, text: z.string().max(BROWSER_CONTROLLER_LIMITS.typeChars).refine(text => text.isWellFormed()).nullable(), deadline_ms: z.number().int().min(1).max(BROWSER_CONTROLLER_LIMITS.actionDurationMs), interior: point.nullable() })
  .refine(request => BROWSER_DRIVER_TEXT_KINDS.includes(request.kind) === (request.text !== null), "text is required for type, fill, select and press, and only for those");

export type BrowserDriverResult =
  | { readonly status: typeof BrowserDriverStatus.Ok; readonly mutated: boolean }
  | { readonly status: typeof BrowserDriverStatus.Refused | typeof BrowserDriverStatus.Uncertain; readonly code: BrowserDriverResultCode; readonly mutated: boolean };
const resultCode = z.enum(BrowserDriverResultCode);
const failure = (status: typeof BrowserDriverStatus.Refused | typeof BrowserDriverStatus.Uncertain) => z.strictObject({ status: z.literal(status), code: resultCode, mutated: z.boolean() }).refine(result => BROWSER_DRIVER_RESULT_CODE_MAP[result.code].kind === status, "code does not belong to this status");
export const BrowserDriverResultWireSchema = z.discriminatedUnion("status", [z.strictObject({ status: z.literal(BrowserDriverStatus.Ok), mutated: z.boolean() }), failure(BrowserDriverStatus.Refused), failure(BrowserDriverStatus.Uncertain)]);

export function browserDriverSnapshotRequest(value: unknown): BrowserDriverSnapshotRequest {
  return fromWire(BrowserDriverSnapshotRequestWireSchema, BrowserDriverSnapshotRequestWireSchema.parse(toWire(BrowserDriverSnapshotRequestWireSchema, value))) as BrowserDriverSnapshotRequest;
}
export function browserDriverActRequest(value: unknown): BrowserDriverActRequest {
  return fromWire(BrowserDriverActRequestWireSchema, BrowserDriverActRequestWireSchema.parse(toWire(BrowserDriverActRequestWireSchema, value))) as BrowserDriverActRequest;
}
export function browserDriverResult(value: unknown): BrowserDriverResult {
  return fromWire(BrowserDriverResultWireSchema, BrowserDriverResultWireSchema.parse(toWire(BrowserDriverResultWireSchema, value))) as BrowserDriverResult;
}
