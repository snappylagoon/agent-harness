import { useEffect, useRef, useState } from "react";
import type { View } from "vega";
import { parseChartSpec } from "./ChartSpec";
import { Button } from "@/components/ui/button";
import { RefreshCwIcon } from "lucide-react";
import { Tip } from "../sidebar/Tip";

const ChartState = { Loading: "loading", Ready: "ready", Failed: "failed" } as const;
type ChartState = { kind: typeof ChartState.Loading } | { kind: typeof ChartState.Ready } | { kind: typeof ChartState.Failed; message: string };

/** A chart spec is data for the CSP interpreter; loaders refuse URLs and image marks never fetch remote content. */
export default function VegaChart({ source, language, streaming }: { source: string; language: string; streaming: boolean }) {
  const root = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<ChartState>({ kind: ChartState.Loading });
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const node = root.current;
    if (node === null) return;
    let live = true, generation = 0;
    let view: View | null = null;
    const render = async () => {
      const mine = ++generation;
      view?.finalize(); view = null;
      node.replaceChildren();
      setState({ kind: ChartState.Loading });
      try {
        const input = parseChartSpec(source);
        const [vega, lite, interpreter] = await Promise.all([import("vega"), import("vega-lite"), import("vega-interpreter")]);
        if (!live || mine !== generation) return;
        const style = getComputedStyle(node);
        const color = (name: string) => style.getPropertyValue(name).trim();
        const config = { background: color("--background"), axis: { labelColor: color("--foreground"), titleColor: color("--foreground"), gridColor: color("--border"), domainColor: color("--border"), tickColor: color("--border") }, legend: { labelColor: color("--foreground"), titleColor: color("--foreground") }, title: { color: color("--foreground") }, range: { category: [1, 2, 3, 4, 5].map(index => color(`--chart-${index}`)) } };
        const spec = language === "vega" ? { ...input, config: { ...(input.config as object ?? {}), ...config } } : lite.compile({ ...input, width: input.width === undefined || input.width === "container" ? Math.max(240, node.clientWidth) - 48 : input.width, config: { ...(input.config as object ?? {}), ...config } } as Parameters<typeof lite.compile>[0]).spec;
        const loader = vega.loader();
        loader.load = async () => { throw new Error("Charts use inline data; URL loading is disabled."); };
        loader.sanitize = async () => { throw new Error("External chart links and images are disabled."); };
        const current = new vega.View(vega.parse(spec as Parameters<typeof vega.parse>[0], undefined, { ast: true }), { renderer: "svg", loader, expr: interpreter.expressionInterpreter }).initialize(node);
        view = current;
        await current.runAsync();
        if (!live || mine !== generation) { current.finalize(); return; }
        setState({ kind: ChartState.Ready });
      } catch (error) {
        if (live && mine === generation) {
          view?.finalize(); view = null;
          node.replaceChildren();
          setState({ kind: ChartState.Failed, message: error instanceof Error ? error.message : "The chart could not be rendered." });
        }
      }
    };
    void render();
    const theme = new MutationObserver(() => void render());
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => { live = false; generation++; theme.disconnect(); view?.finalize(); };
  }, [source, language, retry]);
  return <div data-slot="vega-chart" className="min-w-0 overflow-auto">
    {state.kind === ChartState.Loading ? <p role="status" className="p-3 text-xs text-muted-foreground">Rendering chart…</p> : null}
    {state.kind === ChartState.Failed ? <div role={streaming ? "status" : "alert"} className="p-3 text-xs text-muted-foreground"><p>{streaming ? "Waiting for a complete chart specification…" : state.message}</p>{streaming ? null : <Tip label="Retry chart"><Button size="icon-xs" variant="ghost" aria-label="Retry chart" onClick={() => setRetry(value => value + 1)}><RefreshCwIcon /></Button></Tip>}<pre className="overflow-auto">{source}</pre></div> : null}
    <div key={source} ref={root} />
  </div>;
}
