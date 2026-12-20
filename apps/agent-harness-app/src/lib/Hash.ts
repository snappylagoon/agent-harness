
export function hashParam(name: string, hash: string = window.location.hash): string | null {
  const at = hash.indexOf("?");
  return at === -1 ? null : new URLSearchParams(hash.slice(at + 1)).get(name);
}

export function withQuery(path: string, query: Readonly<Record<string, string | number | null | undefined>>): string {
  const parts = Object.entries(query).flatMap(([key, value]) => (value === null || value === undefined ? [] : [`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`]));
  return parts.length === 0 ? path : `${path}?${parts.join("&")}`;
}
