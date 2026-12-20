import { useSyncExternalStore } from "react";

import type { WindowApi } from "../../native/WindowApi";
import type { WindowFrame, WindowFrameEvent } from "./WindowFrame";
import { INITIAL_WINDOW_FRAME, WindowFrameEventKind, reduceWindowFrame } from "./WindowFrame";


let frame: WindowFrame = INITIAL_WINDOW_FRAME;
const listeners = new Set<() => void>();

export function dispatchWindowFrame(event: WindowFrameEvent): void {
  const next = reduceWindowFrame(frame, event);
  if (next === frame) return;
  frame = next;
  for (const listener of [...listeners]) listener();
}

export function resetWindowFrame(): void {
  frame = INITIAL_WINDOW_FRAME;
  for (const listener of [...listeners]) listener();
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useWindowFrame = (): WindowFrame => useSyncExternalStore(subscribe, () => frame, () => INITIAL_WINDOW_FRAME);

export function followWindowFrame(api: WindowApi): () => void {
  let live = true;
  let unlisten: (() => void) | null = null;
  const refresh = (): void => {
    void api.isMaximized().then((maximized) => { if (live) dispatchWindowFrame({ kind: WindowFrameEventKind.Resized, maximized }); }, () => undefined);
  };
  void Promise.all([api.isDecorated(), api.isMaximized()]).then(
    ([decorated, maximized]) => {
      if (!live) return;
      dispatchWindowFrame({ kind: WindowFrameEventKind.Probed, decorated, maximized });
      if (decorated) return;
      void api.onResized(refresh).then((stop) => { if (live) unlisten = stop; else stop(); }, () => undefined);
    },
    () => { if (live) dispatchWindowFrame({ kind: WindowFrameEventKind.ProbeFailed }); },
  );
  return () => {
    live = false;
    unlisten?.();
    unlisten = null;
  };
}

export function refreshWindowFrame(api: WindowApi): void {
  void api.isMaximized().then((maximized) => dispatchWindowFrame({ kind: WindowFrameEventKind.Resized, maximized }), () => undefined);
}
