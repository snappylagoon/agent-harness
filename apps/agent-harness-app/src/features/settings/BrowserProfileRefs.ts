
export function missingProfileName(name: string, rows: readonly { readonly name: string }[] | undefined): string | null {
  const wanted = name.trim();
  if (wanted === "" || rows === undefined) {
    return null;
  }
  return rows.some((row) => row.name === wanted) ? null : wanted;
}
