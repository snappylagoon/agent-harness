import { parseSecretRef } from "@agent-harness/sessions/secrets/SecretStore";

export type ScannedRow = { readonly id: string; readonly options: unknown };

export type FoundReference = { readonly row: string; readonly field: string; readonly reference: string };

export type FoundPlaintext = { readonly row: string; readonly field: string };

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

export function scanRows(rows: readonly ScannedRow[]): { readonly references: readonly FoundReference[]; readonly plaintext: readonly FoundPlaintext[] } {
  const out = { references: [] as FoundReference[], plaintext: [] as FoundPlaintext[] };
  for (const row of rows) {
    walk(row.id, row.options, "", "", out);
  }
  return out;
}
