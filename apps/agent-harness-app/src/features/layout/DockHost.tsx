import { Suspense, lazy } from "react";

import type { DockviewViewProps } from "./DockviewView";


export const DockviewLazy = lazy(() => import("./DockviewView"));

export function DockHost(props: DockviewViewProps) {
  return (
    <Suspense fallback={null}>
      <DockviewLazy {...props} />
    </Suspense>
  );
}
