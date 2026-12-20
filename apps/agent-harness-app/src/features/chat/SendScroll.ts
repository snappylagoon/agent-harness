import { FollowEventType, FollowKind, reduceFollow } from "./ScrollFollow";
import type { FollowEvent, FollowState } from "./ScrollFollow";


export function sendScrollOf(state: FollowState, storedBefore: number, storedAfter: number): FollowEvent | null {
  if (storedAfter <= storedBefore) return null;
  const request: FollowEvent = { type: FollowEventType.RevealRequired };
  const next = reduceFollow(state, request);
  if (next.kind === FollowKind.RevealRequired) return request;
  return { type: FollowEventType.Revealed };
}
