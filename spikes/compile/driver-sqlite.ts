// The alternative store driver, bun:sqlite (built into Bun: no native addon to embed).
import * as sqlite from "storage-mikro-sqlite";

export const driver: Record<string, object> = { "storage-mikro-sqlite": sqlite };
