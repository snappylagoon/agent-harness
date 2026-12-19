import { assertNever } from "@agent-harness/client-sdk";
export const ViewEvent = { Zoom: "zoom", Reset: "reset", Start: "start", Move: "move", End: "end" } as const;
export type ViewEvent =
  | { kind: typeof ViewEvent.Zoom; factor: number; x: number; y: number }
  | { kind: typeof ViewEvent.Reset }
  | { kind: typeof ViewEvent.Start; id: number; x: number; y: number }
  | { kind: typeof ViewEvent.Move; id: number; x: number; y: number }
  | { kind: typeof ViewEvent.End; id: number };
const Gesture = { Idle: "idle", Dragging: "dragging" } as const;
export type VisualView = { zoom: number; x: number; y: number; gesture: { kind: typeof Gesture.Idle } | { kind: typeof Gesture.Dragging; id: number; x: number; y: number } };
export const INITIAL_VISUAL_VIEW: VisualView = { zoom: 1, x: 0, y: 0, gesture: { kind: Gesture.Idle } };
/** Reset cancels a drag; move/end events from other pointers are stale and ignored. */
export function visualView(state: VisualView, event: ViewEvent): VisualView {
  switch (event.kind) {
    case ViewEvent.Reset: return INITIAL_VISUAL_VIEW;
    case ViewEvent.Zoom: {
      const zoom = Math.min(8, Math.max(0.1, state.zoom * event.factor));
      const ratio = zoom / state.zoom;
      return { ...state, zoom, x: event.x - (event.x - state.x) * ratio, y: event.y - (event.y - state.y) * ratio };
    }
    case ViewEvent.Start: return state.gesture.kind === Gesture.Dragging ? state : { ...state, gesture: { kind: Gesture.Dragging, id: event.id, x: event.x, y: event.y } };
    case ViewEvent.Move: return state.gesture.kind !== Gesture.Dragging || event.id !== state.gesture.id ? state : { ...state, x: state.x + event.x - state.gesture.x, y: state.y + event.y - state.gesture.y, gesture: { ...state.gesture, x: event.x, y: event.y } };
    case ViewEvent.End: return state.gesture.kind !== Gesture.Dragging || event.id !== state.gesture.id ? state : { ...state, gesture: { kind: Gesture.Idle } };
    default: return assertNever(event, "visual view event");
  }
}
