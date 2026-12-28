import { join, resolve } from "node:path";

const REPO = resolve(import.meta.dir, "..", "..", "..");

export const DESKTOP_PLUGINS = join(REPO, "apps", "agent-harness-api", "resources", "plugins.desktop.yaml");
