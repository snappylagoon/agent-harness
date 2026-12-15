import { lazy, Suspense } from "react";

import type { CodeViewerProps } from "./CodeViewer";

/** The only reference to `CodeViewer`: CodeMirror stays out of the main bundle until a file is shown. */
export const LazyCodeViewer = lazy(() => import("./CodeViewer"));

export function SuspendedCodeViewer(props: CodeViewerProps) {
  return (
    <Suspense fallback={<div role="status" aria-busy="true" style={{ height: "100%" }} />}>
      <LazyCodeViewer {...props} />
    </Suspense>
  );
}
