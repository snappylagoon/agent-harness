
export const PUSH_TO_TALK_HOLD_MS = 300;

export const ShortcutBehaviour = { Auto: "auto", Toggle: "toggle", PushToTalk: "push_to_talk" } as const;
export type ShortcutBehaviour = (typeof ShortcutBehaviour)[keyof typeof ShortcutBehaviour];

export const ShortcutMode = { Idle: "idle", Pressed: "pressed", Toggled: "toggled", Releasing: "releasing" } as const;
export type ShortcutState =
  | { mode: typeof ShortcutMode.Idle }
  | { mode: typeof ShortcutMode.Pressed; at: number }
  | { mode: typeof ShortcutMode.Toggled }
  | { mode: typeof ShortcutMode.Releasing };

export const ShortcutEventKind = { Down: "down", Up: "up", Escape: "escape", SessionEnded: "session_ended" } as const;
export type ShortcutEvent =
  | { kind: typeof ShortcutEventKind.Down; at: number; repeat: boolean }
  | { kind: typeof ShortcutEventKind.Up; at: number }
  | { kind: typeof ShortcutEventKind.Escape | typeof ShortcutEventKind.SessionEnded };

export const ShortcutEffect = { None: "none", Start: "start", Stop: "stop", Cancel: "cancel" } as const;
export type ShortcutEffect = (typeof ShortcutEffect)[keyof typeof ShortcutEffect];

export const initialShortcut: ShortcutState = { mode: ShortcutMode.Idle };

const stay = (state: ShortcutState): { state: ShortcutState; effect: ShortcutEffect } => ({ state, effect: ShortcutEffect.None });

export function reduceShortcut(state: ShortcutState, event: ShortcutEvent, behaviour: ShortcutBehaviour = ShortcutBehaviour.Auto): { state: ShortcutState; effect: ShortcutEffect } {
  switch (event.kind) {
    case ShortcutEventKind.Down:
      if (event.repeat) return stay(state);
      if (state.mode === ShortcutMode.Idle) return { state: { mode: ShortcutMode.Pressed, at: event.at }, effect: ShortcutEffect.Start };
      if (state.mode === ShortcutMode.Toggled) return { state: { mode: ShortcutMode.Releasing }, effect: ShortcutEffect.Stop };
      return stay(state);
    case ShortcutEventKind.Up:
      if (state.mode === ShortcutMode.Pressed) {
        const held = behaviour === ShortcutBehaviour.PushToTalk || (behaviour === ShortcutBehaviour.Auto && event.at - state.at >= PUSH_TO_TALK_HOLD_MS);
        return held
          ? { state: { mode: ShortcutMode.Idle }, effect: ShortcutEffect.Stop }
          : stay({ mode: ShortcutMode.Toggled });
      }
      if (state.mode === ShortcutMode.Releasing) return stay({ mode: ShortcutMode.Idle });
      return stay(state);
    case ShortcutEventKind.Escape:
      if (state.mode === ShortcutMode.Pressed || state.mode === ShortcutMode.Toggled) return { state: { mode: ShortcutMode.Idle }, effect: ShortcutEffect.Cancel };
      return stay(state);
    case ShortcutEventKind.SessionEnded:
      return stay({ mode: ShortcutMode.Idle });
    default:
      return stay(state);
  }
}
