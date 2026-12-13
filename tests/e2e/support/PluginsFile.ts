import { join, resolve } from "node:path";

const REPO = resolve(import.meta.dir, "..", "..", "..");

/** The plugins file of the desktop app: a run starts from a copy of it (no scripted provider is written over it: the specs run on a real model). */
export const DESKTOP_PLUGINS = join(REPO, "config", "plugins.desktop.yaml");
