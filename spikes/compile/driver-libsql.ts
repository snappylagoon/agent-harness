// The default store driver, libSQL (a native addon: build.ts embeds it).
import * as libsql from "storage-mikro-libsql";

export const driver: Record<string, object> = { "storage-mikro-libsql": libsql };
