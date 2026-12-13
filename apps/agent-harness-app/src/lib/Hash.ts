// The query part of the location hash (`#/files/f1?unit=3`). The router matches on the path and leaves the query to the screen.

export function hashParam(name: string, hash: string = window.location.hash): string | null {
  const at = hash.indexOf("?");
  return at === -1 ? null : new URLSearchParams(hash.slice(at + 1)).get(name);
}

/** A path with a query: `withQuery("/files/f1", { unit: 3 })` is `/files/f1?unit=3`; a null or undefined value is left out. */
export function withQuery(path: string, query: Readonly<Record<string, string | number | null | undefined>>): string {
  const parts = Object.entries(query).flatMap(([key, value]) => (value === null || value === undefined ? [] : [`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`]));
  return parts.length === 0 ? path : `${path}?${parts.join("&")}`;
}
