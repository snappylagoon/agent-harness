let keepFor: string | null = null;

export const keepSheetForNextArrivalAt = (prefix: string): void => { keepFor = prefix; };

export function takeSheetKeep(arrivedAt: string): boolean {
  const keep = keepFor !== null && arrivedAt.startsWith(keepFor);
  keepFor = null;
  return keep;
}
