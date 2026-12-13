import { basename } from "node:path";
import { fileURLToPath } from "node:url";

import type { Row } from "./Row";

const done = { kind: "plugin", ref: "docs-tools@acme", name: "docs-tools@acme", message: "installed docs-tools@acme", changed: true };
// Any file that exists will do for the upload: this one.
const thisFile = fileURLToPath(import.meta.url);

export const ROWS: readonly Row[] = [
  {
    name: "marketplace ls",
    argv: ["marketplace", "ls"],
    script: {
      "marketplace.list": {
        marketplaces: [{ name: "acme", source: "acme/plugins", kind: "git", plugins: 2 }],
        plugins: [],
        installed: [{ spec: "docs-tools@acme", scope: "user", version: "1.0.0", commit: null, enabled: true, installPath: "/p", present: true }],
        imports: [{ name: "team-skills", source: "path:/s", id: "imp_1", commit: null, addedAt: "2026-12-02T09:00:00.000Z", skills: 4 }],
        scopes: ["user"],
      },
    },
    method: "marketplace.list",
    params: {},
    human: ["MARKETPLACE", "acme", "docs-tools@acme", "team-skills"],
    json: { marketplaces: [{ name: "acme" }] },
  },
  {
    name: "marketplace inspect",
    argv: ["marketplace", "inspect", "acme/skills", "--kind", "skills"],
    script: {
      "marketplace.inspect": {
        kind: "skills", ref: "acme/skills", name: "skills", version: null, source: "github:acme/skills", commit: "abc123",
        contents: { name: "skills", version: null, skills: 2, commands: 0, scripts: ["bin/run.sh"], hooks: false, mcp: false, apps: false, agents: [] },
        skillNames: ["review", "plan"],
      },
    },
    method: "marketplace.inspect",
    params: { kind: "skills", ref: "acme/skills" },
    human: ["source:", "github:acme/skills", "bin/run.sh", "review, plan"],
    json: { commit: "abc123" },
  },
  { name: "marketplace add", argv: ["marketplace", "add", "docs-tools@acme", "--trusted", "--scope", "project"], script: { "marketplace.add": done }, method: "marketplace.add", params: { kind: "plugin", ref: "docs-tools@acme", scope: "project", trusted: true }, human: ["installed docs-tools@acme"], json: { changed: true } },
  { name: "marketplace update", argv: ["marketplace", "update", "acme"], script: { "marketplace.update": { ...done, kind: "marketplace", ref: "acme", message: "updated acme", changed: false } }, method: "marketplace.update", params: { kind: "marketplace", ref: "acme", trusted: false }, human: ["updated acme (no change)"], json: { ref: "acme" } },
  { name: "marketplace rm", argv: ["marketplace", "rm", "acme", "--yes"], script: { "marketplace.remove": { ...done, kind: "marketplace", message: "removed acme" } }, method: "marketplace.remove", params: { kind: "marketplace", ref: "acme" }, human: ["removed acme"], json: { kind: "marketplace" } },
  { name: "marketplace enable", argv: ["marketplace", "enable", "docs-tools@acme"], script: { "marketplace.set_enabled": { ...done, message: "enabled docs-tools@acme" } }, method: "marketplace.set_enabled", params: { ref: "docs-tools@acme", enabled: true }, human: ["enabled docs-tools@acme"], json: { name: "docs-tools@acme" } },
  { name: "marketplace disable", argv: ["marketplace", "disable", "docs-tools@acme", "--scope", "local"], script: { "marketplace.set_enabled": { ...done, message: "disabled docs-tools@acme" } }, method: "marketplace.set_enabled", params: { ref: "docs-tools@acme", enabled: false, scope: "local" }, human: ["disabled docs-tools@acme"], json: { name: "docs-tools@acme" } },
  { name: "marketplace upload", argv: ["marketplace", "upload", thisFile], script: { "marketplace.upload": { ref: "upl_1", name: basename(thisFile), bytes: 10 } }, method: "marketplace.upload", params: { name: basename(thisFile) }, human: ["uploaded", "as upl_1", "inspect upl_1 --kind skills"], json: { ref: "upl_1" } },
];
