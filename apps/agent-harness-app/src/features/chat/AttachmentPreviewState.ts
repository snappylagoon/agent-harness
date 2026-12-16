// The composer's attachment row, pure: which attachments get a preview thumbnail, their number in the message, and the object URLs a preview owns.
// A raster image is a thumbnail; anything else (a document, pasted text, svg, which could run script) stays a chip.

/** What one attachment of the row looks like. */
export const PreviewShape = { Thumbnail: "thumbnail", Chip: "chip" } as const;
export type PreviewShape = (typeof PreviewShape)[keyof typeof PreviewShape];

export type PreviewEntry<T> = { readonly id: string; readonly item: T; readonly index: number; readonly shape: PreviewShape };

type Named = { readonly type: string };

const RASTER = /^image\/(png|jpeg|gif|webp|avif|bmp)$/i;

/** A raster type the browser may decode on its own. */
export const previewable = (file: Named): boolean => RASTER.test(file.type.split(";", 1)[0]!.trim());

/** The row: every attachment keeps its number in the message (1 based, over images and other files alike). */
export function previewEntries<T extends { readonly id: string; readonly file: Named }>(chips: readonly T[]): readonly PreviewEntry<T>[] {
  return chips.map((item, position) => ({ id: item.id, item, index: position + 1, shape: previewable(item.file) ? PreviewShape.Thumbnail : PreviewShape.Chip }));
}

/** The URLs after the row changed: one for each thumbnail still in the row (kept as they are), a new one for each new thumbnail, none for the rest. `revoke` runs for every URL that is dropped. */
export function reconcileUrls<T extends { readonly id: string; readonly file: Named }>(
  current: ReadonlyMap<string, string>,
  chips: readonly T[],
  make: (item: T) => string,
  revoke: (url: string) => void,
): ReadonlyMap<string, string> {
  const next = new Map<string, string>();
  for (const entry of previewEntries(chips)) {
    if (entry.shape === PreviewShape.Chip) continue;
    next.set(entry.id, current.get(entry.id) ?? make(entry.item));
  }
  for (const [id, url] of current) if (!next.has(id)) revoke(url);
  return next;
}
