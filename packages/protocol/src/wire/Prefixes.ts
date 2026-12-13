/** The two URL prefixes of the server: one home for the strings, imported everywhere (docs/specs/API_SHAPE_PLAN.md). */

/** The model API: the OpenRouter-shaped routes and our own model kinds. */
export const AI_PREFIX = "/api/v1/ai";
/** The harness API: the method catalogue as REST, the WebSocket and the server's own routes. */
export const HARNESS_PREFIX = "/api/v1/harness";

/** Inbound webhooks: `POST /api/v1/hooks/<name>`, the one route whose authentication is a signature and not a bearer token. */
export const HOOKS_PREFIX = "/api/v1/hooks";

/** The WebSocket of the harness API. */
export const WS_PATH = `${HARNESS_PREFIX}/ws`;
/** The server's own stop request: a route of the server, not a method of the catalogue (an operator's `admin:operator` token). */
export const SHUTDOWN_PATH = `${HARNESS_PREFIX}/shutdown`;
/** `meta.describe` and `meta.whoami` as REST routes. */
export const META_PATH = `${HARNESS_PREFIX}/meta`;
export const WHOAMI_PATH = `${HARNESS_PREFIX}/whoami`;

/** The web bundle the sidecar serves to the app (docs/SELF_EDIT.md): the active version, and the files of its folder. Static public code. */
export const WEB_BUNDLE_VERSION_PATH = "/app-bundle/version";
export const WEB_BUNDLE_PATH_PREFIX = "/app-bundle/";
