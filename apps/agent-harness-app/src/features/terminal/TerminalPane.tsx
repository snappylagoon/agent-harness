import { useCallback, useEffect, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";

import { useClient } from "../../client/ClientProvider";
import { Button } from "@/components/ui/button";
import type { LayoutScope, PaneId, PaneRef } from "../layout/Layout";
import { updatePaneRef } from "../layout/Layout";
import { updateLayout } from "../layout/LayoutStore";
import { usePane } from "../layout/PaneContext";
import { DEFAULT_COLS, DEFAULT_ROWS, ENDED_NOTE, GONE_NOTE, RESIZE_DEBOUNCE_MS } from "./Constants";
import { TerminalHeader } from "./TerminalHeader";
import { NO_ESCAPE, isSearchChord, routeKey } from "./TerminalKeys";
import type { EscapeState } from "./TerminalKeys";
import { startTerminalStream } from "./TerminalStream";
import type { TerminalStream } from "./TerminalStream";
import { detectWindowsPty, getTermFactory } from "./Xterm";
import type { TermHandle } from "./Xterm";
import { isResizeHolding } from "../../lib/ResizeHold";
import { createHoldGate } from "../../lib/ResizeHoldGate";
import { ProbeCounter, probeCount } from "../../lib/ResizeProbe";

// A terminal pane (renderer `always`: it stays mounted while hidden, so the screen and the stream are not lost). It saves only `{terminalId, cwd, title}` in
// its layout ref. A pane restored after a restart attaches again; when the host no longer knows the terminal, or the shell ended, a banner says so, the screen
// stays, and Respawn opens a new shell in the same folder in this same pane. Keys: the terminal gets them first, apart from the documented escape set
// (`TerminalKeys.ts`). The pane shows a focus ring while the terminal has the keyboard.

/** The pane's frame, with the hook a WebView2 spec reads the screen through. */
type TextReadable = HTMLElement & { aghText?: () => string; aghSize?: () => { cols: number; rows: number }; aghRepaint?: () => void };

type Phase = { readonly name: "connecting" } | { readonly name: "live" } | { readonly name: "ended"; readonly note: string };

export function TerminalPane({ paneId, scope, terminal }: { paneId: PaneId; scope: LayoutScope; terminal: PaneRef }) {
  const client = useClient();
  const { focused } = usePane();
  const terminalId = terminal.terminalId;
  const mountRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const handleRef = useRef<TermHandle | null>(null);
  const streamRef = useRef<TerminalStream | null>(null);
  const escapeRef = useRef<EscapeState>(NO_ESCAPE);
  const [phase, setPhase] = useState<Phase>(terminalId === undefined ? { name: "ended", note: GONE_NOTE } : { name: "connecting" });
  const [searching, setSearching] = useState(false);
  const [respawnError, setRespawnError] = useState<string | null>(null);

  useEffect(() => {
    if (terminalId === undefined || mountRef.current === null) {
      return;
    }
    const element = mountRef.current;
    let disposed = false;
    let resizeTimer: ReturnType<typeof setTimeout> | undefined;
    // The PTY size is sent once the size settles, and never during a panel drag (lib/ResizeHold.ts): the screen is refitted locally (cheap), the host hears of the final size after the drag.
    const sendSize = (): void => {
      clearTimeout(resizeTimer);
      const next = handleRef.current?.fit();
      if (next !== undefined) {
        // a person changed the pane: the pane's size wins over whoever set the size before
        probeCount(ProbeCounter.PtyResize);
        streamRef.current?.resize(next.cols, next.rows, "claim");
      }
    };
    const sizeGate = createHoldGate(sendSize);
    let observer: ResizeObserver | undefined;
    setPhase({ name: "connecting" });
    void (async () => {
      const handle = await getTermFactory()({ windowsPty: await detectWindowsPty() });
      if (disposed) {
        handle.dispose();
        return;
      }
      handleRef.current = handle;
      (frameRef.current as TextReadable | null)?.setAttribute("data-terminal-live", "true");
      if (frameRef.current !== null) {
        (frameRef.current as TextReadable).aghText = () => handle.text();
        (frameRef.current as TextReadable).aghSize = () => handle.size();
        (frameRef.current as TextReadable).aghRepaint = () => handle.repaint();
      }
      handle.mount(element);
      const stream = startTerminalStream(client, terminalId, {
        sink: handle,
        onLive: () => setPhase((current) => (current.name === "connecting" ? { name: "live" } : current)),
        onExit: () => setPhase({ name: "ended", note: ENDED_NOTE }),
        onGone: () => setPhase({ name: "ended", note: GONE_NOTE }),
      });
      streamRef.current = stream;
      handle.onData((data) => stream.send(data));
      const size = handle.fit();
      stream.resize(size.cols, size.rows, "claim");
      // a new size of the pane (a split, a drag, maximise, restore) refits and tells the host once the size settles
      if (typeof ResizeObserver !== "undefined") {
        observer = new ResizeObserver(() => {
          clearTimeout(resizeTimer);
          resizeTimer = setTimeout(() => {
            if (isResizeHolding()) handleRef.current?.fit();
            sizeGate.request();
          }, RESIZE_DEBOUNCE_MS);
        });
        observer.observe(element);
      }
    })();
    return () => {
      disposed = true;
      clearTimeout(resizeTimer);
      sizeGate.dispose();
      observer?.disconnect();
      streamRef.current?.stop();
      streamRef.current = null;
      handleRef.current?.dispose();
      handleRef.current = null;
    };
  }, [client, terminalId]);

  // the pane that gets the keyboard hands it to its shell
  useEffect(() => {
    if (focused && !searching) {
      handleRef.current?.focus();
    }
  }, [focused, searching, phase.name]);

  // The terminal owns the keyboard: a key stops here, except the escape set, which goes on to the dock's window listener.
  useEffect(() => {
    const element = mountRef.current;
    if (element === null) {
      return;
    }
    const onKey = (event: KeyboardEvent): void => {
      const verdict = routeKey(event, escapeRef.current, Date.now());
      escapeRef.current = verdict.next;
      if (verdict.to === "app") {
        return;
      }
      event.stopPropagation();
      if (verdict.to === "leave") {
        frameRef.current?.focus();
      } else if (isSearchChord(event)) {
        event.preventDefault();
        setSearching(true);
      }
    };
    element.addEventListener("keydown", onKey);
    return () => element.removeEventListener("keydown", onKey);
  }, []);

  const respawn = useCallback(async () => {
    setRespawnError(null);
    const size = handleRef.current?.fit() ?? { cols: DEFAULT_COLS, rows: DEFAULT_ROWS };
    try {
      const made = await client.terminals.create({ cols: size.cols, rows: size.rows, ...(terminal.cwd === undefined ? {} : { cwd: terminal.cwd }) });
      updateLayout(scope, (doc) => updatePaneRef(doc, paneId, { terminalId: made.id, cwd: made.cwd }));
    } catch (error) {
      setRespawnError(error instanceof Error ? error.message : "The terminal could not be opened");
    }
  }, [client, paneId, scope, terminal.cwd]);

  const onSearchKey = (event: ReactKeyboardEvent<HTMLInputElement>): void => {
    if (event.key === "Escape") {
      event.stopPropagation();
      setSearching(false);
    } else if (event.key === "Enter") {
      handleRef.current?.search(event.currentTarget.value, !event.shiftKey);
    }
  };

  return (
    <div
      ref={frameRef}
      tabIndex={-1}
      data-terminal-id={terminalId}
      data-terminal-phase={phase.name}
      className="group/terminal relative flex h-full min-h-0 min-w-0 flex-col bg-background text-foreground outline-none"
    >
      {/* The one focus indicator: an overlay above the header and the screen (an inset ring on the frame is painted under its opaque children, so only the transparent header showed it) */}
      <span
        aria-hidden
        data-slot="terminal-focus"
        className="pointer-events-none absolute inset-0 z-20 ring-2 ring-inset ring-ring opacity-0 group-focus-within/terminal:opacity-100 group-focus/terminal:opacity-100"
      />
      {searching ? (
        <input
          autoFocus
          aria-label="Search terminal"
          placeholder="Search (Enter next, Shift+Enter previous, Esc closes)"
          onKeyDown={onSearchKey}
          className="absolute right-2 top-2 z-10 w-72 rounded border bg-background px-2 py-1 text-sm"
        />
      ) : null}
      {terminalId === undefined ? null : <TerminalHeader terminalId={terminalId} />}
      {/* The padding is a margin of the element xterm opens in: the fit measures that element, so its size is exactly the room the grid has. `overflow-clip` (not `hidden`): a grid wider than
          the pane must never be scrolled sideways by the browser (it scrolls a hidden box to show the cursor, which cut the first columns off). xterm's scrolled-back inset shadow is black by default, here the border colour. */}
      <div aria-label="Terminal" data-slot="terminal-screen" className="relative min-h-0 flex-1 overflow-clip bg-background text-foreground">
        <div ref={mountRef} className="absolute inset-1 overflow-clip bg-background text-foreground [--vscode-scrollbar-shadow:var(--border)]" />
      </div>
      {phase.name === "ended" ? (
        <div role="status" data-slot="terminal-ended" className="flex h-(--chrome-height) shrink-0 items-center gap-3 overflow-x-auto [scrollbar-width:none] border-t bg-muted px-3 text-sm">
          <span className="min-w-0 flex-1 truncate" title={phase.note}>{phase.note}</span>
          {respawnError === null ? null : <span className="min-w-0 truncate text-destructive" title={respawnError}>{respawnError}</span>}
          <Button size="sm" className="h-(--chrome-control-height) shrink-0" onClick={() => void respawn()}>
            Respawn
          </Button>
        </div>
      ) : null}
    </div>
  );
}
