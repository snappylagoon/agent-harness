import { useEffect, useState } from "react";
import type { ComponentType } from "react";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { RichBlock } from "./RichBlock";
import { RefreshCwIcon } from "lucide-react";
import { useNearScroll } from "./useNearScroll";

export type CodeFenceProps = { text: string; language: string };
const LoadState = { Loading: "loading", Ready: "ready", Failed: "failed" } as const;
type LoadState = { kind: typeof LoadState.Loading } | { kind: typeof LoadState.Ready; component: ComponentType<CodeFenceProps> } | { kind: typeof LoadState.Failed };

// The editor module is loaded once: after that, every code block starts as the editor, so it is drawn once and keeps its height.
let loaded: ComponentType<CodeFenceProps> | null = null;

/** For tests: the next code block starts as plain text again, as the first one of a fresh app does. */
export function forgetCodeEditor(): void {
  loaded = null;
}

/** Starts loading the code editor before a code block needs it; resolves when it is ready (or has failed: a block then shows plain text). */
export function preloadCodeEditor(): Promise<void> {
  if (loaded !== null) return Promise.resolve();
  return import("./MarkdownCodeMirror").then(module => { loaded = module.MarkdownCodeMirror; }, () => undefined);
}

/** True once the code editor is loaded, or after `waitMs` at the most (0 or less: at once, and nothing is loaded) (a chat that opens waits this long for it, so its code blocks are drawn once). */
export function useCodeEditorReady(waitMs: number): boolean {
  const [ready, setReady] = useState(loaded !== null);
  useEffect(() => {
    if (ready || waitMs <= 0) return;
    let live = true;
    const done = (): void => { if (live) setReady(true); };
    void preloadCodeEditor().then(done);
    const timer = setTimeout(done, waitMs);
    return () => { live = false; clearTimeout(timer); };
  }, [ready, waitMs]);
  return ready || waitMs <= 0;
}

// The plain form of a block, as tall as the editor (13px, line height 1.4, 8px above and below), so the swap moves nothing.
// A `pre` draws no line after a final newline and none for an empty text; the editor draws one.
const plainText = (text: string): string => text === "" || text.endsWith("\n") ? `${text}\n` : text;

// The editor's text starts after its line numbers and fold marks: the plain text starts there too, so it does not jump
// sideways, and a line that needs a scrollbar in the editor has one here as well.
const gutterOf = (text: string): string => `calc(32px + ${Math.max(2, String(text.split("\n").length).length)}ch)`;

/**
 * A code block is plain text until it is near what is seen: each editor forces a layout of the page when it is made,
 * so a chat that made all of them as it opened took seconds (docs/APP.md, "How a chat settles when it opens").
 */
export function CodeFence(props: CodeFenceProps) {
  const [ref, near] = useNearScroll();
  const [load, setLoad] = useState<LoadState>(() => loaded === null ? { kind: LoadState.Loading } : { kind: LoadState.Ready, component: loaded });
  useEffect(() => {
    if (load.kind !== LoadState.Loading) return;
    let live = true;
    void import("./MarkdownCodeMirror").then(module => { loaded = module.MarkdownCodeMirror; if (live) setLoad({ kind: LoadState.Ready, component: module.MarkdownCodeMirror }); }, () => { if (live) setLoad({ kind: LoadState.Failed }); });
    return () => { live = false; };
  }, [load.kind]);
  if (load.kind === LoadState.Ready && near) return <load.component {...props} />;
  return <RichBlock code type={props.language} copyText={() => props.text} actions={load.kind === LoadState.Failed ? <DropdownMenuItem onClick={() => setLoad({ kind: LoadState.Loading })}><RefreshCwIcon />Retry editor</DropdownMenuItem> : undefined}>
    <pre ref={ref} style={{ paddingLeft: gutterOf(props.text) }} className="overflow-auto rounded-b-md bg-(--code-block-background) py-2 pr-0.5 font-[ui-monospace,Consolas,monospace] text-[13px] leading-[1.4]"><code data-language={props.language}>{plainText(props.text)}</code></pre>
  </RichBlock>;
}
