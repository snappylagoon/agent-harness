/** The kinds of host-authored queue updates. Clients never choose one: the host writes it on the request it stores. */
export const RequestOriginKind = {
  AssignmentResult: "assignment_result",
  AssignmentQuestion: "assignment_question",
  BackgroundResult: "background_result",
} as const;
export type RequestOriginKind = (typeof RequestOriginKind)[keyof typeof RequestOriginKind];
export const REQUEST_ORIGIN_KINDS: readonly RequestOriginKind[] = Object.values(RequestOriginKind);
