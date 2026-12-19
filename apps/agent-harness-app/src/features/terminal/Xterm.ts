import { MAX_WEBGL_CONTEXTS } from "./Constants";
import type { TerminalSink } from "./TerminalStream";

// The screen of a terminal pane: xterm 6 with the fit, search and WebGL addons, behind a small handle so the pane and its tests do not depend on the
// library. Everything is loaded with a dynamic import when the first terminal opens, so the chat bundle does not carry it. The WebGL renderer is used
// while fewer than `MAX_WEBGL_CONTEXTS` are live (a browser allows only a handful), else, and after a lost context, the DOM renderer.

export type WindowsPty = { readonly backend: "conpty"; readonly buildNumber: number };

export type TermHandle = TerminalSink & {
  mount(element: HTMLElement): void;
  onData(listener: (data: string) => void): void;
  /** Fit to the element and answer the new size. */
  fit(): { readonly cols: number; readonly rows: number };
  focus(): void;
  /** The lines of the screen and its scrollback as text (the WebView2 spec reads it; the screen is drawn on a canvas). */
  text(): string;
  /** The grid the screen has now. */
  size(): { readonly cols: number; readonly rows: number };
  /** Drop what the renderer cached (the WebGL glyph atlas) and draw every row again. */
  repaint(): void;
  /** Find the next (or previous) match of `text`; false when there is none. */
  search(text: string, forward: boolean): boolean;
  dispose(): void;
};

export type TermFactory = (options: { readonly windowsPty?: WindowsPty }) => Promise<TermHandle>;

let liveWebgl = 0;
/** How many WebGL contexts the terminals hold (the tests). */
export const liveWebglContexts = (): number => liveWebgl;

/** Windows 11 reports a platform version of 13 or more (`userAgentData`), build 22000 and up; anything else is taken as Windows 10. */
export const windowsBuildOf = (platformVersion: string | undefined): number => (Number.parseInt(platformVersion ?? "0", 10) >= 13 ? 22_631 : 19_045);

type UserAgentData = { readonly getHighEntropyValues?: (hints: string[]) => Promise<{ platformVersion?: string }> };

/** `windowsPty` for xterm when the page runs on Windows (ConPTY re-renders the screen, xterm must know), else nothing. */
export async function detectWindowsPty(): Promise<WindowsPty | undefined> {
  if (typeof navigator === "undefined" || !/windows/i.test(navigator.userAgent)) {
    return undefined;
  }
  const data = (navigator as unknown as { userAgentData?: UserAgentData }).userAgentData;
  const high = await data?.getHighEntropyValues?.(["platformVersion"]).catch(() => undefined);
  return { backend: "conpty", buildNumber: windowsBuildOf(high?.platformVersion) };
}

export const createXtermHandle: TermFactory = async ({ windowsPty }) => {
  const [{ Terminal }, { FitAddon }, { SearchAddon }, { WebglAddon }] = await Promise.all([import("@xterm/xterm"), import("@xterm/addon-fit"), import("@xterm/addon-search"), import("@xterm/addon-webgl")]);
  await import("@xterm/xterm/css/xterm.css");
  const term = new Terminal({
    cursorBlink: true,
    scrollback: 5_000,
    fontSize: 13,
    fontFamily: "ui-monospace, Consolas, 'Cascadia Mono', Menlo, monospace",
    ...(windowsPty === undefined ? {} : { windowsPty }),
  });
  const fit = new FitAddon();
  const search = new SearchAddon();
  term.loadAddon(fit);
  term.loadAddon(search);
  let webgl: InstanceType<typeof WebglAddon> | null = null;
  const dropWebgl = (): void => {
    if (webgl !== null) {
      webgl.dispose();
      webgl = null;
      liveWebgl -= 1;
    }
  };
  // the WebGL renderer caches glyphs in a texture atlas: after a resize, a font load or a change of pixel ratio a cell can keep an old glyph, so the cache is dropped and the rows drawn again
  const repaint = (): void => {
    try {
      webgl?.clearTextureAtlas();
      term.refresh(0, term.rows - 1);
    } catch {
      // a renderer that is going away (a lost context) has nothing to redraw
    }
  };
  let host: HTMLElement | null = null;
  let ratioWatch: MediaQueryList | undefined;
  const onRatio = (): void => {
    watchRatio();
    repaint();
  };
  const watchRatio = (): void => {
    ratioWatch?.removeEventListener("change", onRatio);
    ratioWatch = typeof matchMedia === "function" ? matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`) : undefined;
    ratioWatch?.addEventListener("change", onRatio);
  };
  const onFonts = (): void => repaint();
  // the screen takes the app's colours (the mount element has the page background and foreground tokens), again when the light or dark class of the root changes
  let themeWatch: MutationObserver | undefined;
  return {
    mount(element) {
      const retheme = (): void => {
        const style = getComputedStyle(element);
        term.options.theme = { background: style.backgroundColor, foreground: style.color, cursor: style.color };
        // Xterm draws its own track; let its layout owner reserve the same width
        // as native scrollbars rather than overriding the slider's DOM geometry.
        const scrollbarSize = parseFloat(style.getPropertyValue("--scrollbar-size"));
        if (Number.isFinite(scrollbarSize) && scrollbarSize > 0) {
          term.options.overviewRuler = { ...term.options.overviewRuler, width: scrollbarSize };
        }
      };
      retheme();
      if (typeof MutationObserver !== "undefined") {
        themeWatch = new MutationObserver(retheme);
        themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
      }
      host = element;
      term.open(element);
      watchRatio();
      document.fonts?.addEventListener?.("loadingdone", onFonts);
      if (liveWebgl < MAX_WEBGL_CONTEXTS) {
        try {
          webgl = new WebglAddon();
          liveWebgl += 1;
          webgl.onContextLoss(dropWebgl);
          term.loadAddon(webgl);
        } catch {
          dropWebgl();
        }
      }
    },
    write: (bytes, done) => term.write(bytes, done),
    reset: () => term.reset(),
    onData: (listener) => void term.onData(listener),
    fit() {
      // a pane that is hidden or not laid out yet has no size: fitting would shrink the grid to a sliver the shell then redraws into
      if (host !== null && host.clientWidth > 0 && host.clientHeight > 0) {
        fit.fit();
        repaint();
      }
      return { cols: term.cols, rows: term.rows };
    },
    resize(cols, rows) {
      // after what was written before it: xterm parses writes later, so a resize now would cut into the middle of them
      term.write("", () => {
        if (term.cols !== cols || term.rows !== rows) {
          term.resize(cols, rows);
        }
        // not inside the write callback: an exception there stops xterm's write queue for good
        setTimeout(repaint, 0);
      });
    },
    focus: () => term.focus(),
    size: () => ({ cols: term.cols, rows: term.rows }),
    repaint,
    text() {
      const buffer = term.buffer.active;
      return Array.from({ length: buffer.length }, (_, row) => buffer.getLine(row)?.translateToString(true) ?? "").join("\n");
    },
    search: (text, forward) => (forward ? search.findNext(text) : search.findPrevious(text)),
    dispose() {
      themeWatch?.disconnect();
      ratioWatch?.removeEventListener("change", onRatio);
      document.fonts?.removeEventListener?.("loadingdone", onFonts);
      dropWebgl();
      term.dispose();
    },
  };
};

let factory: TermFactory = createXtermHandle;
export const getTermFactory = (): TermFactory => factory;
/** Swap the factory (the tests: jsdom has no canvas); no argument restores xterm. */
export const setTermFactory = (next: TermFactory = createXtermHandle): void => {
  factory = next;
};
