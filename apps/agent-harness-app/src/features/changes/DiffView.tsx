import { lazy, Suspense } from "react";
import type { DiffFile } from "./Changes";

const CodeMirrorDiff = lazy(() => import("./CodeMirrorDiff"));

export function DiffView({ file }: { file: DiffFile }) {
  return <Suspense fallback={<p role="status" className="text-xs text-muted-foreground">Loading diff editor?</p>}><CodeMirrorDiff file={file} /></Suspense>;
}
