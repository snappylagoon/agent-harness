export interface IPatchLine {
  readonly kind: "same" | "removed" | "added";
  readonly text: string;
}

export interface IPatchHunk {
  readonly header: string;
  readonly lines: IPatchLine[];
}

export interface IPatchSection {
  binary: boolean;
  readonly hunks: IPatchHunk[];
}

/** Parses unified `git diff` output into one section per file, in order. */
export function parsePatch(text: string): IPatchSection[] {
  const sections: IPatchSection[] = [];
  for (const line of text.split("\n")) {
    if (line.startsWith("diff --git ")) {
      sections.push({ binary: false, hunks: [] });
      continue;
    }
    const section = sections[sections.length - 1];
    if (section === undefined) {
      continue;
    }
    const hunk = section.hunks[section.hunks.length - 1];
    if (line.startsWith("@@")) {
      section.hunks.push({ header: line, lines: [] });
    } else if (hunk === undefined) {
      section.binary = section.binary || line.startsWith("Binary files ") || line.startsWith("GIT binary patch");
    } else if (line.startsWith("+")) {
      hunk.lines.push({ kind: "added", text: line.slice(1) });
    } else if (line.startsWith("-")) {
      hunk.lines.push({ kind: "removed", text: line.slice(1) });
    } else if (line.startsWith(" ")) {
      hunk.lines.push({ kind: "same", text: line.slice(1) });
    }
  }
  return sections;
}
