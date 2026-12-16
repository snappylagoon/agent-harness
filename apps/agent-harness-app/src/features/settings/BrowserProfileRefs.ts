// The reference to a browser access profile is its NAME (agent definition `browser_profile`, setting `agent.browser.profile`): a name the machine lacks adds no restriction.

/** The name when it is set and the loaded list lacks it; `null` when it is empty, present, or the list is not loaded yet. */
export function missingProfileName(name: string, rows: readonly { readonly name: string }[] | undefined): string | null {
  const wanted = name.trim();
  if (wanted === "" || rows === undefined) {
    return null;
  }
  return rows.some((row) => row.name === wanted) ? null : wanted;
}
