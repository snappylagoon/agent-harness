import { MAX_WEBGL_CONTEXTS } from "./Constants";
import type { TerminalSink } from "./TerminalStream";
import { TERMINAL_THEMES } from "./TerminalTheme";


export type WindowsPty = { readonly backend: "conpty"; readonly buildNumber: number };

export type TermHandle = TerminalSink & {
  mount(element: HTMLElement): void;
  onData(listener: (data: string) => void): void;
  fit(): { readonly cols: number; readonly rows: number };
  focus(): void;
  text(): string;
  size(): { readonly cols: number; readonly rows: number };
  repaint(): void;
  search(text: string, forward: boolean): boolean;
  dispose(): void;
};

export type TermFactory = (options: { readonly windowsPty?: WindowsPty }) => Promise<TermHandle>;

let liveWebgl = 0;
export const liveWebglContexts = (): number => liveWebgl;

export const windowsBuildOf = (platformVersion: string | undefined): number => (Number.parseInt(platformVersion ?? "0", 10) >= 13 ? 22_631 : 19_045);

type UserAgentData = { readonly getHighEntropyValues?: (hints: string[]) => Promise<{ platformVersion?: string }> };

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
  const repaint = (): void => {
    try {
      webgl?.clearTextureAtlas();
      term.refresh(0, term.rows - 1);
    } catch {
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
  let themeWatch: MutationObserver | undefined;
  return {
    mount(element) {
      const retheme = (): void => {
        const style = getComputedStyle(element);
        const palette = document.documentElement.classList.contains("dark") ? TERMINAL_THEMES.dark : TERMINAL_THEMES.light;
        term.options.theme = { ...palette, background: style.backgroundColor };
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
      if (host !== null && host.clientWidth > 0 && host.clientHeight > 0) {
        fit.fit();
        repaint();
      }
      return { cols: term.cols, rows: term.rows };
    },
    resize(cols, rows) {
      term.write("", () => {
        if (term.cols !== cols || term.rows !== rows) {
          term.resize(cols, rows);
        }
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
export const setTermFactory = (next: TermFactory = createXtermHandle): void => {
  factory = next;
};
