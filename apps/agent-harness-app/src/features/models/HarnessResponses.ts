type ProbedHarness = { readonly harnessId: string; readonly probeId: number };

/** Status and model responses share a probe identity: a slower response must not restore an older account's data. */
export function newestHarnessResponse<T extends ProbedHarness>(
  previous: { readonly harnesses: readonly T[] } | undefined,
  incoming: { readonly harnesses: readonly T[] },
): { readonly harnesses: readonly T[] } {
  if (previous === undefined) return incoming;
  const byId = new Map(previous.harnesses.map(row => [row.harnessId, row]));
  return {
    ...incoming,
    harnesses: incoming.harnesses.map(row => {
      const current = byId.get(row.harnessId);
      return current !== undefined && current.probeId > row.probeId ? current : row;
    }),
  };
}

/** A newer availability response invalidates an older account's models before rediscovery completes. */
export function harnessModelsAtStatus<T extends ProbedHarness & { readonly state: string; readonly models: readonly unknown[] }>(
  answer: { readonly harnesses: readonly T[] },
  status: { readonly harnesses: readonly (ProbedHarness & { readonly state: string })[] } | undefined,
): { readonly harnesses: readonly T[] } {
  const statuses = new Map(status?.harnesses.map(row => [row.harnessId, row]));
  return { ...answer, harnesses: answer.harnesses.map(row => {
    const current = statuses.get(row.harnessId);
    return current !== undefined && current.probeId > row.probeId ? { ...row, probeId: current.probeId, state: current.state, models: [] } : row;
  }) };
}
