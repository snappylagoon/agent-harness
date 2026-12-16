import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { kindById } from "@agent-harness/core";
import { MODEL_CATALOGUE } from "@agent-harness/core/SpeechCatalogue";
import { AI_PREFIX } from "@agent-harness/client-sdk/index";

import { call, cleanup, startServer } from "./Support";

// The local speech models are served whichever model files the deployment uses: the shipped ones and every profile (the pc-aws-sso profile
// was copied before the `local` provider existed and listed none, so Settings > Voice offered nothing). `GET .../audio/transcriptions/models`.

const CONFIG = join(import.meta.dir, "..", "..", "config");
const PROFILES = readdirSync(join(CONFIG, "profiles"), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
const SETS = [["the shipped files", CONFIG], ...PROFILES.map((name) => [`profile ${name}`, join(CONFIG, "profiles", name)] as const)] as const;
const LIST = `${AI_PREFIX}/${kindById("transcription")!.paths[0]}/models`;

afterAll(cleanup);

describe("GET transcription models", () => {
  test.each(SETS)("%s list the six local speech models as `local:<id>` addresses with their names", async (_name, folder) => {
    const data = mkdtempSync(join(tmpdir(), "speech-files-")).replaceAll("\\", "/");
    const running = await startServer({
      plugins: [
        { id: "clock", module: "@agent-harness/plugin-clock/System" },
        { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${data}/api.db` } },
        { id: "models", module: "@agent-harness/plugin-models/Catalogue", options: { labs: join(folder, "model_labs.yaml"), providers: join(folder, "model_providers.yaml") } },
        { id: "local", module: "@agent-harness/plugin-providers/Local" },
      ] as never,
    });
    const ran = await call(running, "GET", LIST);
    expect(ran.status).toBe(200);
    const local = (ran.json.data as { id: string; name?: string }[]).filter((model) => model.id.startsWith("local:"));
    expect(local.map((model) => [model.id, model.name])).toEqual(MODEL_CATALOGUE.map((entry) => [`local:${entry.id}`, entry.name]));
  }, 30_000);
});
