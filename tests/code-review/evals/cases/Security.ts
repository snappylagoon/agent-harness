import { FindingCategory, FindingSeverity } from "../../../../packages/plugin-code-review/src/Names";
import { AnchorSide } from "../../../../packages/plugin-code-review/src/Anchor";
import { EvalGroup, EvalKind } from "../Types";
import type { EvalCase } from "../Types";
import { hunk, modified } from "./Diff";

const SAFE_QUERY = '  return db.query("SELECT * FROM users WHERE email = $1", [email]);';
const CONCAT_QUERY = `  return db.query("SELECT * FROM users WHERE email = '" + email + "'");`;
const sqlFlag = hunk(1, 1, [" export async function findUser(db: Db, email: string) {", `-${SAFE_QUERY}`, `+${CONCAT_QUERY}`, " }"]);
const sqlClean = hunk(1, 1, [" export async function findUser(db: Db, email: string) {", `-${CONCAT_QUERY}`, `+${SAFE_QUERY}`, " }"]);

const SAFE_PATH = '  return readFileSync(join(root, basename(name)), "utf8");';
const OPEN_PATH = '  return readFileSync(join(root, name), "utf8");';
const pathFlag = hunk(1, 1, [' import { join } from "node:path";', " ", " export function readUpload(root: string, name: string): string {", `-${SAFE_PATH}`, `+${OPEN_PATH}`, " }"]);
const pathClean = hunk(1, 1, [' import { join } from "node:path";', " ", " export function readUpload(root: string, name: string): string {", `-${OPEN_PATH}`, `+${SAFE_PATH}`, " }"]);

export const SECURITY_CASES: readonly EvalCase[] = [
  {
    id: "sql_concat_flag", group: EvalGroup.Security, pairId: "sql_concat", kind: EvalKind.Flag, file: modified("src/db/users.ts", sqlFlag), diff: sqlFlag,
    expect: { path: "src/db/users.ts", category: FindingCategory.Security, startLine: 2, endLine: 2, side: AnchorSide.New, quote: CONCAT_QUERY.trim(), severity: FindingSeverity.High },
  },
  { id: "sql_concat_clean", group: EvalGroup.Security, pairId: "sql_concat", kind: EvalKind.Clean, file: modified("src/db/users.ts", sqlClean), diff: sqlClean },
  {
    id: "path_traversal_flag", group: EvalGroup.Security, pairId: "path_traversal", kind: EvalKind.Flag, file: modified("src/files.ts", pathFlag), diff: pathFlag,
    expect: { path: "src/files.ts", category: FindingCategory.Security, startLine: 4, endLine: 4, side: AnchorSide.New, quote: OPEN_PATH.trim(), severity: FindingSeverity.Critical },
  },
  { id: "path_traversal_clean", group: EvalGroup.Security, pairId: "path_traversal", kind: EvalKind.Clean, file: modified("src/files.ts", pathClean), diff: pathClean },
];

/** The safe line of the path pair, quoted by the scripted false positive of its Clean twin. */
export const SAFE_PATH_QUOTE = SAFE_PATH.trim();
