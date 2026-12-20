
export type FrameHeader = readonly [name: string, value: string];

const sourcesOf = (policy: string): readonly string[] | null => {
  for (const directive of policy.split(";")) {
    const [name, ...sources] = directive.trim().split(/\s+/);
    if (name?.toLowerCase() === "frame-ancestors") {
      return sources.map((source) => source.toLowerCase());
    }
  }
  return null;
};

function ancestorsAllow(sources: readonly string[], embedder: string): boolean {
  const origin = embedder.toLowerCase();
  const scheme = `${origin.split(":")[0]}:`;
  const host = origin.replace(/^[a-z]+:\/\//, "");
  return sources.some((source) => source === "*" || source === origin || source === scheme || source === host);
}

export function forbidsFraming(headers: readonly FrameHeader[], embedder: string): boolean {
  for (const [name, value] of headers) {
    const key = name.toLowerCase();
    if (key === "x-frame-options") {
      const values = value.split(",").map((one) => one.trim().toLowerCase());
      if (values.some((one) => one === "deny" || one === "sameorigin")) {
        return true;
      }
    } else if (key === "content-security-policy") {
      const sources = sourcesOf(value);
      if (sources !== null && !ancestorsAllow(sources, embedder)) {
        return true;
      }
    }
  }
  return false;
}
