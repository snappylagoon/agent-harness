import { lazy } from "react";
import type { RouteDef } from "../../router/Router";
import { ProjectsPage } from "../../features/projects/ProjectsPage";
import { ProjectsScreen } from "./ProjectsScreen";
const WorkspaceScreen = lazy(() => import("../chat/WorkspaceScreen").then((module) => ({ default: module.WorkspaceScreen })));
// The new-session landing is a tab of the workspace's dock (a draft chat pane, `Layout.ts`): these routes show the workspace, which holds the open tabs.
export const chatsNewRoute: RouteDef = { id: "chats-new", path: "/chats/new", title: "New session", fullBleed: true, element: () => <WorkspaceScreen /> };
export const chatsSessionRoute: RouteDef = { id: "chats-session", path: "/chats/sessions/:sessionId", title: "Chat", fullBleed: true, element: () => <WorkspaceScreen /> };
export const chatsRoute: RouteDef = { id: "chats", path: "/chats", title: "Chats", fullBleed: true, element: () => <WorkspaceScreen /> };
export const projectsRoute: RouteDef = { id: "projects", path: "/projects", title: "Projects", fullBleed: true, sidebar: () => <ProjectsScreen sidebar />, element: () => <ProjectsPage /> };
export const projectNewRoute: RouteDef = { id: "project-new", path: "/projects/:projectId/new", title: "New session", fullBleed: true, element: () => <WorkspaceScreen /> };
export const projectSessionRoute: RouteDef = { id: "project-session", path: "/projects/:projectId/sessions/:sessionId", title: "Chat", fullBleed: true, element: () => <WorkspaceScreen /> };
export const projectRoute: RouteDef = { id: "project", path: "/projects/:projectId", title: "Project", fullBleed: true, element: () => <WorkspaceScreen /> };
