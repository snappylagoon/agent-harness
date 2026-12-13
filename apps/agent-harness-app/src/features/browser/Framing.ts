// Whether a page refuses to be shown in the Browser pane's iframe (pure). An iframe that is refused still fires `load` (it shows the browser's error page), so the
// pane reads the response headers through the shell (`native.frameHeaders`) and asks this rule. The embedder is the app's own origin, never the page's: a
// `SAMEORIGIN` page refuses it too.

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

/** Does one `frame-ancestors` source list let `embedder` (an origin such as `http://tauri.localhost`) in? */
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
      // a list ("DENY, SAMEORIGIN") is every value at once; ALLOW-FROM is obsolete and ignored by browsers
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
