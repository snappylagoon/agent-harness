import type { ElementContent, Root } from "hast";

const reference = /(?<![\p{L}\p{N}_/#])#([1-9]\d*)(?![\p{L}\p{N}_])/gu;

export function issueReferenceNumber(href: string | undefined): number | null {
  const match = /^#([1-9]\d*)$/.exec(href ?? "");
  const number = Number(match?.[1]);
  return Number.isSafeInteger(number) ? number : null;
}

function linkReferences(nodes: ElementContent[]): ElementContent[] {
  return nodes.flatMap((node): ElementContent[] => {
    if (node.type === "element") {
      if (node.tagName !== "a" && node.tagName !== "code" && node.tagName !== "pre") {
        node.children = linkReferences(node.children);
      }
      return [node];
    }
    if (node.type !== "text") return [node];
    const parts: ElementContent[] = [];
    let cursor = 0;
    for (const match of node.value.matchAll(reference)) {
      const label = match[0];
      if (issueReferenceNumber(label) === null) continue;
      if (match.index > cursor) parts.push({ type: "text", value: node.value.slice(cursor, match.index) });
      parts.push({ type: "element", tagName: "a", properties: { href: label }, children: [{ type: "text", value: label }] });
      cursor = match.index + label.length;
    }
    if (cursor === 0) return [node];
    if (cursor < node.value.length) parts.push({ type: "text", value: node.value.slice(cursor) });
    return parts;
  });
}

export function linkIssueReferences() {
  return (tree: Root): void => {
    for (const block of tree.children) {
      if (block.type === "element" && block.tagName !== "pre") block.children = linkReferences(block.children);
    }
  };
}
