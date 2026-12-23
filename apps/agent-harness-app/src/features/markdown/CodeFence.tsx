import { useEffect, useState } from "react";
import type { ComponentType } from "react";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { RichBlock } from "./RichBlock";
import { RefreshCwIcon } from "lucide-react";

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

export function CodeFence(props: CodeFenceProps) {
  const [load, setLoad] = useState<LoadState>(() => loaded === null ? { kind: LoadState.Loading } : { kind: LoadState.Ready, component: loaded });
  useEffect(() => {
    if (load.kind !== LoadState.Loading) return;
    let live = true;
    void import("./MarkdownCodeMirror").then(module => { loaded = module.MarkdownCodeMirror; if (live) setLoad({ kind: LoadState.Ready, component: module.MarkdownCodeMirror }); }, () => { if (live) setLoad({ kind: LoadState.Failed }); });
    return () => { live = false; };
  }, [load.kind]);
  if (load.kind === LoadState.Ready) return <load.component {...props} />;
  return <RichBlock code type={props.language} copyText={() => props.text} actions={load.kind === LoadState.Failed ? <DropdownMenuItem onClick={() => setLoad({ kind: LoadState.Loading })}><RefreshCwIcon />Retry editor</DropdownMenuItem> : undefined}>
    <pre className="overflow-auto rounded-b-md bg-(--code-block-background) p-2 font-mono text-[0.8125rem]"><code data-language={props.language}>{props.text}</code></pre>
  </RichBlock>;
}
