import { parseSecretRef } from "@agent-harness/sessions/secrets/SecretStore";

/** One plugins row as the scan reads it: its id and the options it was given. */
export type ScannedRow = { readonly id: string; readonly options: unknown };

/** A secret reference found in a row: where (the field path) and the reference as written. Never a value. */
export type FoundReference = { readonly row: string; readonly field: string; readonly reference: string };

/** A plain value in a field that holds a secret: where, never what. */
export type FoundPlaintext = { readonly row: string; readonly field: string };

/**
 * A field is taken to hold a secret when its last name ends in one of these (`apiKey`, `secretAccessKey`, `accessKeyId`, `token`,
 * `password`, `api_key`). A name that ends in `Env`, `Ref` or `_ref` names where the secret is, not the secret.
 */
const SECRET_FIELD = /(secret|token|password|passwd|api_?key|access_?key(_?id)?)$/i;

function holdsSecret(name: string): boolean {
  return SECRET_FIELD.test(name);
}

function plain(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype;
}

function walk(row: string, value: unknown, path: string, name: string, out: { references: FoundReference[]; plaintext: FoundPlaintext[] }): void {
  if (typeof value === "string") {
    if (parseSecretRef(value) !== null) {
      out.references.push({ row, field: path, reference: value.trim() });
    } else if (holdsSecret(name) && value !== "") {
      out.plaintext.push({ row, field: path });
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => walk(row, item, `${path}[${index}]`, name, out));
    return;
  }
  if (plain(value)) {
    for (const [key, item] of Object.entries(value)) {
      walk(row, item, path === "" ? key : `${path}.${key}`, key, out);
    }
  }
}

/** Every secret reference in the rows' options, and every plain value in a field that holds a secret. Order follows the rows. */
export function scanRows(rows: readonly ScannedRow[]): { readonly references: readonly FoundReference[]; readonly plaintext: readonly FoundPlaintext[] } {
  const out = { references: [] as FoundReference[], plaintext: [] as FoundPlaintext[] };
  for (const row of rows) {
    walk(row.id, row.options, "", "", out);
  }
  return out;
}
