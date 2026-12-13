import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Row } from "./Row";

const opsFile = join(mkdtempSync(join(tmpdir(), "agha-models-")), "ops.json");
writeFileSync(opsFile, '[{"kind":"provider","op":"hide","id":"openrouter"}]');

const row = { kind: "provider", id: "openrouter", fields: {}, origin: "shipped", hidden: false, enabled: true, refused: null };

export const ROWS: readonly Row[] = [
  { name: "models catalogue show", argv: ["models", "catalogue", "show", "--kind", "provider", "--id", "openrouter"], script: { "model_catalogue.read": { labs: [], models: [], providers: [row], links: [] } }, method: "model_catalogue.read", params: { kind: "provider", id: "openrouter" }, human: ["KIND", "openrouter", "enabled"], json: { providers: [{ id: "openrouter" }] } },
  { name: "models catalogue apply", argv: ["models", "catalogue", "apply", "--in", opsFile], script: { "model_catalogue.apply": { rows: [{ ...row, hidden: true }] } }, method: "model_catalogue.apply", params: { ops: [{ kind: "provider", op: "hide", id: "openrouter" }] }, human: ["applied 1 op", "hidden"], json: { rows: [{ hidden: true }] } },
  { name: "models catalogue test", argv: ["models", "catalogue", "test", "--provider", "openrouter"], script: { "model_catalogue.test": { ok: true, latencyMs: 12, checks: [{ name: "reachable", ok: true, detail: "200" }] } }, method: "model_catalogue.test", params: { provider: "openrouter" }, human: ["ok:", "12 ms", "reachable"], json: { ok: true } },
  { name: "models still lists", argv: ["models"], script: { "models.list": { items: [], nextCursor: null } }, method: "models.list", params: {}, human: ["no models"], json: { items: [] } },
];
