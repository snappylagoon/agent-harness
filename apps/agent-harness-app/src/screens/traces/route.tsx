import { lazy } from "react";
import type { RouteDef } from "../../router/Router";
import { TRACE_ROUTE } from "./paths";

const TraceScreen = lazy(() => import("./TraceScreen").then((module) => ({ default: module.TraceScreen })));

export const tracesRoute: RouteDef = {
  id: "traces",
  path: TRACE_ROUTE,
  title: "Trace",
  parent: "sessions",
  fullBleed: true,
  element: ({ sessionId, turnId }) => <TraceScreen key={`${sessionId}/${turnId}`} sessionId={sessionId ?? ""} turnId={turnId ?? ""} />,
};

