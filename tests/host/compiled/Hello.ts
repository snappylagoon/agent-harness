// The smallest compiled host, the entry of tests/host/CompiledBuild.test.ts: libSQL file store, fake provider, one scripted turn, and an
// extraction in the Worker. Every module is handed over as a value (`modules`); no import by name is left for the bundler to miss.
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as clock from "@agent-harness/plugin-clock/System";
import * as storage from "@agent-harness/plugin-storage/Storage";
import * as models from "@agent-harness/plugin-models/Inline";
import * as fake from "@agent-harness/plugin-providers/Fake";
import * as own from "@agent-harness/plugin-harnesses/AgentHarness";
import * as router from "@agent-harness/plugin-harnesses/Router";
import { docxExtractor } from "@agent-harness/plugin-extractors";
import { createHost } from "@agent-harness/host";
import { FileExtractors } from "@agent-harness/sessions/files/Extractor";
import * as libsql from "storage-mikro-libsql";

import { DOCX, docx, para } from "../../extractors/Fixtures";

const work = mkdtempSync(join(tmpdir(), "compiled-hello-"));
mkdirSync(join(work, "data"));
const extractors = new FileExtractors({ workerUrl: new URL("./Worker.ts", import.meta.url) }).register(docxExtractor);
const host = await createHost({
  plugins: [
    { id: "clock", module: "@agent-harness/plugin-clock/System" },
    { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${join(work, "data", "hello.db").replaceAll("\\", "/")}` } },
    { id: "models", module: "@agent-harness/plugin-models/Inline" },
    { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["Hello from the scripted model."], cycle: false } },
    { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
    { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
  ],
  modules: {
    "@agent-harness/plugin-clock/System": clock,
    "@agent-harness/plugin-storage/Storage": storage,
    "@agent-harness/plugin-models/Inline": models,
    "@agent-harness/plugin-providers/Fake": fake,
    "@agent-harness/plugin-harnesses/AgentHarness": own,
    "@agent-harness/plugin-harnesses/Router": router,
    "storage-mikro-libsql": libsql,
  },
  agent: { model: "fake:scripted" },
  polling: { heartbeatSeconds: 0 },
});
const caller = { id: "me", name: null, kind: "user" } as const;
const { session } = await host.createSession({ caller });
const turn = await host.generate({ caller, sessionId: session.id, message: "Hi" });
const extraction = await extractors.extract({ bytes: docx(para("from the worker")), mediaType: DOCX });
console.log(JSON.stringify({ state: turn.turn.state, unit: extraction.units[0]?.text }));
await host.dispose();
process.exit(0);
