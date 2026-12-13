import type { RouteDef } from "./router/Router";
import { attachmentsRoute, fileRoute } from "./screens/attachments/route";
import { boardRoute } from "./screens/board/route";
import { chatRoute } from "./screens/chat/route";
import { memoryRoute } from "./screens/memory/route";
import { modelsRoute } from "./screens/models/route";
import { panelsRoute } from "./screens/panels/route";
import { chatsNewRoute, chatsRoute, chatsSessionRoute, projectNewRoute, projectRoute, projectSessionRoute, projectsRoute } from "./screens/projects/route";
import { searchRoute } from "./screens/search/route";
import { sessionsAllRoute, sessionsRoute } from "./screens/sessions/route";
import { settingsRoute } from "./screens/settings/route";
import { tracesRoute } from "./screens/traces/route";

// THE ROUTE TABLE. A screen is a folder `src/screens/<name>/` whose `route.tsx` exports one `RouteDef`; adding a screen is one import
// and one line here (docs/APP.md, "Adding a screen"). Order in this array is match order; the sidebar order is each route's `nav.order`.
export const routes: readonly RouteDef[] = [
  chatsNewRoute,
  chatsSessionRoute,
  chatsRoute,
  projectsRoute,
  projectNewRoute,
  projectSessionRoute,
  projectRoute,
  attachmentsRoute,
  boardRoute,
  sessionsAllRoute, // before the chat: `/sessions/all` is a screen, `/sessions/:id` a session
  chatRoute,
  fileRoute,
  memoryRoute,
  modelsRoute,
  panelsRoute,
  searchRoute,
  sessionsRoute,
  settingsRoute,
  tracesRoute,
];

/** Where `#/` goes. */
export const HOME_PATH = "/chats";
