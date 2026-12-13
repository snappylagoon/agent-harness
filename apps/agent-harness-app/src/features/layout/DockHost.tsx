import { Suspense, lazy } from "react";

import type { DockviewViewProps } from "./DockviewView";

// The dock component with its library loaded on demand: the chunk is fetched when the dock first renders, not at start.

export const DockviewLazy = lazy(() => import("./DockviewView"));

export function DockHost(props: DockviewViewProps) {
  return (
    <Suspense fallback={null}>
      <DockviewLazy {...props} />
    </Suspense>
  );
}
