import { readFileSync } from "node:fs";
import { join } from "node:path";

/** Reads a recorded gh output from `tests/projects/fixtures/`. */
export const fixture = (name: string): string => readFileSync(join(import.meta.dir, "..", "fixtures", name), "utf8");

/** The same fixture with `hasNextPage` switched on (a first page of review threads). */
export const withNextPage = (text: string): string => text.replace('"hasNextPage": false, "endCursor": "Y1"', '"hasNextPage": true, "endCursor": "Y1"');
