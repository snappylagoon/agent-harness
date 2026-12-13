import { lazy } from "react";
import type { RouteDef } from "../../router/Router";
import { TRACE_ROUTE } from "./paths";

// Loaded when the route is first opened (the shell shows a skeleton meanwhile): the main bundle holds no screen.
const TraceScreen = lazy(() => import("./TraceScreen").then((module) => ({ default: module.TraceScreen })));

// No sidebar entry: a trace is opened from a turn of the chat; the sessions entry stays highlighted.
export const tracesRoute: RouteDef = {
  id: "traces",
  path: TRACE_ROUTE,
  title: "Trace",
  parent: "sessions",
  element: ({ sessionId, turnId }) => <TraceScreen key={`${sessionId}/${turnId}`} sessionId={sessionId ?? ""} turnId={turnId ?? ""} />,
};
