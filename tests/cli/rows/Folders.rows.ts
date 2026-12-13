import type { Row } from "./Row";

const project = { id: "prj_1", kind: "coding" };
const folder = { path: "/srv/data", access: "ask", project };

export const ROWS: readonly Row[] = [
  { name: "folders ls", argv: ["folders", "ls"], script: { "workspace.folders.list": { items: [folder], nextCursor: null } }, method: "workspace.folders.list", params: {}, human: ["/srv/data", "ask", "coding"], json: { items: [{ path: "/srv/data" }] } },
  { name: "folders add", argv: ["folders", "add", "/srv/data", "--access", "full"], script: { "workspace.folders.add": { ...folder, access: "full" } }, method: "workspace.folders.add", params: { path: "/srv/data", access: "full" }, human: ["/srv/data (full), project prj_1 (coding)"], json: { access: "full", project } },
  { name: "folders rm", argv: ["folders", "rm", "/srv/data", "--yes"], script: { "workspace.folders.remove": {} }, method: "workspace.folders.remove", params: { path: "/srv/data" }, human: ["removed /srv/data"], json: {} },
];
