import { lazy } from "react";
import type { RouteDef } from "../../router/Router";
import { ISSUES_ROUTE } from "./paths";

const IssuesScreen = lazy(() => import("./IssuesScreen").then((module) => ({ default: module.IssuesScreen })));

export const issuesRoute: RouteDef = {
  id: "project-issues",
  path: ISSUES_ROUTE,
  title: "Issues",
  fullBleed: true,
  element: ({ projectId }) => <IssuesScreen key={projectId ?? ""} projectId={projectId ?? ""} />,
};
