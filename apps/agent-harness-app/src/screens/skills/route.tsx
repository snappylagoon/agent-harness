import { lazy } from "react";
import type { RouteDef } from "../../router/Router";

const SkillScreen = lazy(() => import("./SkillScreen").then((module) => ({ default: module.SkillScreen })));

export const skillRoute: RouteDef = {
  id: "skill",
  path: "/skills/:name",
  title: "Skill",
  element: (params) => <SkillScreen name={decodeURIComponent(params["name"] ?? "")} />,
  fullBleed: true,
};
