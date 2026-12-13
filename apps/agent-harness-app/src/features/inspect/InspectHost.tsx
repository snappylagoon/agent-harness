import { Suspense, lazy, useEffect, useState } from "react";

import { useInspected } from "./Inspect";

// The shell's end of the inspect dialog: nothing is loaded until something is inspected (the dialog draws the MCP and skill pages' pieces, a chunk of its own), and
// once loaded it stays, so closing and opening again is quick.

const InspectDialog = lazy(() => import("./InspectDialog").then((module) => ({ default: module.InspectDialog })));

export function InspectHost() {
  const { current } = useInspected();
  const [wanted, setWanted] = useState(false);
  useEffect(() => {
    if (current !== null) {
      setWanted(true);
    }
  }, [current]);
  return wanted ? (
    <Suspense fallback={null}>
      <InspectDialog />
    </Suspense>
  ) : null;
}
