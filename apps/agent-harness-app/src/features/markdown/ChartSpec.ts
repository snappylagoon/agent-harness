/** Inline data only, matching the Markdown renderer's no-automatic-external-fetch policy. */
export function parseChartSpec(source: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(source);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("A chart needs a JSON object.");
  const check = (value: unknown): void => {
    if (value === null || typeof value !== "object") return;
    for (const [key, item] of Object.entries(value)) {
      if (key === "url" || key === "href" || ((key === "type" || key === "mark") && item === "image")) throw new Error("Use inline chart data; external URLs and image marks are not loaded.");
      check(item);
    }
  };
  check(parsed);
  return parsed as Record<string, unknown>;
}
