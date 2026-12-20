
export const TYPING_REPORT_MS = 3_000;

export const TypingKind = { Idle: "idle", Typing: "typing" } as const;
export type TypingKind = (typeof TypingKind)[keyof typeof TypingKind];

export type TypingState = { readonly kind: typeof TypingKind.Idle } | { readonly kind: typeof TypingKind.Typing; readonly reportedAt: number };

export const TypingEventType = { Text: "text", Stop: "stop" } as const;
export type TypingEvent = { readonly type: typeof TypingEventType.Text; readonly now: number } | { readonly type: typeof TypingEventType.Stop };

export const IDLE: TypingState = { kind: TypingKind.Idle };

export function typingStep(state: TypingState, event: TypingEvent): { readonly state: TypingState; readonly report: boolean | null } {
  if (event.type === TypingEventType.Stop) {
    return state.kind === TypingKind.Typing ? { state: IDLE, report: false } : { state, report: null };
  }
  if (state.kind === TypingKind.Idle || event.now - state.reportedAt >= TYPING_REPORT_MS) {
    return { state: { kind: TypingKind.Typing, reportedAt: event.now }, report: true };
  }
  return { state, report: null };
}

let typingIn: string | null = null;

export const typingSession = (): string | null => typingIn;

export function setTypingSession(sessionId: string | null): void {
  typingIn = sessionId;
}
