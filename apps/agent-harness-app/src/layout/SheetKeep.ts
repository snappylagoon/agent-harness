/**
 * A shell segment (Chats, Projects) opens the mobile sheet and then navigates. A workspace address is committed only after its
 * session or project resolved, so the path changes after the sheet opened and `CloseSheetOnNavigate` would close it at once.
 * The segment names the path prefix whose next arrival keeps the sheet; any other arrival closes it and clears the mark.
 */
let keepFor: string | null = null;

export const keepSheetForNextArrivalAt = (prefix: string): void => { keepFor = prefix; };

/** True once for an arrival the sheet should survive. */
export function takeSheetKeep(arrivedAt: string): boolean {
  const keep = keepFor !== null && arrivedAt.startsWith(keepFor);
  keepFor = null;
  return keep;
}
