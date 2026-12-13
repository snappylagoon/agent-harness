import { afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { LocalFileStore } from "@agent-harness/sessions/files/Local";
import { fileStoreRules } from "./FileStoreContract";

const directory = mkdtempSync(join(tmpdir(), "files-local-"));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

fileStoreRules("local", async () => ({ store: new LocalFileStore({ directory }), presigns: false }));
