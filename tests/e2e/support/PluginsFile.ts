import { join, resolve } from "node:path";

const REPO = resolve(import.meta.dir, "..", "..", "..");

export const DESKTOP_PLUGINS = join(REPO, "config", "plugins.desktop.yaml");
