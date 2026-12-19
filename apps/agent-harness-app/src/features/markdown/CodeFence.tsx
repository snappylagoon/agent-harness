import { useEffect, useState } from "react";
import type { ComponentType } from "react";
import { Button } from "@/components/ui/button";
import { RichBlock } from "./RichBlock";
import { RefreshCwIcon } from "lucide-react";
import { Tip } from "../sidebar/Tip";

export type CodeFenceProps = { text: string; language: string };
const LoadState = { Loading: "loading", Ready: "ready", Failed: "failed" } as const;
type LoadState = { kind: typeof LoadState.Loading } | { kind: typeof LoadState.Ready; component: ComponentType<CodeFenceProps> } | { kind: typeof LoadState.Failed };

/** Loading -> ready/failed; retry returns to loading; unmount cancels delivery. Source is always readable. */
export function CodeFence(props: CodeFenceProps) {
  const [load, setLoad] = useState<LoadState>({ kind: LoadState.Loading });
  useEffect(() => {
    if (load.kind !== LoadState.Loading) return;
    let live = true;
    void import("./MarkdownCodeMirror").then(module => { if (live) setLoad({ kind: LoadState.Ready, component: module.MarkdownCodeMirror }); }, () => { if (live) setLoad({ kind: LoadState.Failed }); });
    return () => { live = false; };
  }, [load.kind]);
  if (load.kind === LoadState.Ready) return <load.component {...props} />;
  return <RichBlock code type={props.language} copyText={() => props.text} actions={load.kind === LoadState.Failed ? <Tip label="Retry editor"><Button size="icon-xs" variant="ghost" aria-label="Retry editor" onClick={() => setLoad({ kind: LoadState.Loading })}><RefreshCwIcon /></Button></Tip> : undefined}>
    <pre className="overflow-auto rounded-b-md bg-(--code-block-background) p-2 font-mono text-[0.8125rem]"><code data-language={props.language}>{props.text}</code></pre>
  </RichBlock>;
}
