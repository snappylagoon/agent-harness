import { Suspense, lazy, useEffect, useState } from "react";

import { useInspected } from "./Inspect";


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
