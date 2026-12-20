const cache = new Map<string, RegExp>();

function escapeRegex(char: string): string {
  return char.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function fnmatchTranslate(pattern: string): RegExp {
  const cached = cache.get(pattern);
  if (cached !== undefined) {
    return cached;
  }
  let out = "";
  let i = 0;
  while (i < pattern.length) {
    const char = pattern.charAt(i);
    i += 1;
    if (char === "*") {
      out += ".*";
    } else if (char === "?") {
      out += ".";
    } else if (char === "[") {
      let j = i;
      if (j < pattern.length && pattern.charAt(j) === "!") {
        j += 1;
      }
      if (j < pattern.length && pattern.charAt(j) === "]") {
        j += 1;
      }
      while (j < pattern.length && pattern.charAt(j) !== "]") {
        j += 1;
      }
      if (j >= pattern.length) {
        out += "\[";
      } else {
        let body = pattern.slice(i, j).replaceAll("\\", "\\\\");
        i = j + 1;
        if (body.startsWith("!")) {
          body = `^${body.slice(1)}`;
        } else if (body.startsWith("^")) {
          body = `\${body}`;
        }
        out += `[${body.replaceAll("]", "\]")}]`;
      }
    } else {
      out += escapeRegex(char);
    }
  }
  const compiled = new RegExp(`^(?:${out})$`, "s");
  cache.set(pattern, compiled);
  return compiled;
}

export function fnmatchCase(name: string, pattern: string): boolean {
  return fnmatchTranslate(pattern).test(name);
}
