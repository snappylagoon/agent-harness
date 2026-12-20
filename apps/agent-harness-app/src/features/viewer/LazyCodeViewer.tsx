import { lazy, Suspense } from "react";

import type { CodeViewerProps } from "./CodeViewer";

export const LazyCodeViewer = lazy(() => import("./CodeViewer"));

export function SuspendedCodeViewer(props: CodeViewerProps) {
  return (
    <Suspense fallback={<div role="status" aria-busy="true" style={{ height: "100%" }} />}>
      <LazyCodeViewer {...props} />
    </Suspense>
  );
}
