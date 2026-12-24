import type { RouteDef } from "./router/Router";
import { attachmentsRoute, fileRoute } from "./screens/attachments/route";
import { boardRoute } from "./screens/board/route";
import { chatRoute } from "./screens/chat/route";
import { issuesRoute } from "./screens/issues/route";
import { memoryRoute } from "./screens/memory/route";
import { modelsRoute } from "./screens/models/route";
import { panelsRoute } from "./screens/panels/route";
import { chatsNewRoute, chatsRoute, chatsSessionRoute, projectNewRoute, projectRoute, projectSessionRoute, projectsRoute } from "./screens/projects/route";
import { searchRoute } from "./screens/search/route";
import { sessionsAllRoute, sessionsRoute } from "./screens/sessions/route";
import { settingsRoute } from "./screens/settings/route";
import { skillRoute } from "./screens/skills/route";
import { tracesRoute } from "./screens/traces/route";

export const routes: readonly RouteDef[] = [
  chatsNewRoute,
  chatsSessionRoute,
  chatsRoute,
  projectsRoute,
  projectNewRoute,
  projectSessionRoute,
  projectRoute,
  issuesRoute,
  attachmentsRoute,
  boardRoute,
  sessionsAllRoute,
  chatRoute,
  fileRoute,
  memoryRoute,
  modelsRoute,
  panelsRoute,
  searchRoute,
  sessionsRoute,
  settingsRoute,
  skillRoute,
  tracesRoute,
];

export const HOME_PATH = "/chats";
