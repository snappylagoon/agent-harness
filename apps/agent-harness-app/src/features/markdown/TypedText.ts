/** Markdown for text a person typed: line breaks stay, HTML shows as typed, and inline pills sit in the text through markers. */
type Node = { type: string; value?: string; url?: string; children?: Node[]; data?: unknown };

const MARK = /\uE000(\d+)\uE001/g;
const BLOCK_PARENTS: ReadonlySet<string> = new Set(["root", "blockquote", "listItem", "footnoteDefinition"]);

export const slotMark = (index: number): string => `\uE000${index}\uE001`;

export function remarkTypedText({ raws }: { readonly raws: readonly string[] }) {
  const restore = (value: string): string => value.replace(MARK, (mark, at: string) => raws[Number(at)] ?? mark);
  const slot = (at: string): Node => ({ type: "text", value: "", data: { hName: "span", hProperties: { dataSlotAt: at }, hChildren: [] } });
  const inline = (value: string): Node[] =>
    value.split(MARK).flatMap((part, index) => {
      // split() with one group alternates text and marker numbers.
      if (index % 2 === 1) return [slot(part)];
      return part.split("\n").flatMap((line, at) => [...(at === 0 ? [] : [{ type: "break" }]), ...(line === "" ? [] : [{ type: "text", value: line }])]);
    });
  const walk = (node: Node): void => {
    if (node.url !== undefined) node.url = restore(node.url);
    if (node.children === undefined) return;
    node.children = node.children.flatMap((child) => {
      if (child.type === "text") return inline(child.value ?? "");
      if (child.type === "html") {
        const typed = inline(child.value ?? "");
        return BLOCK_PARENTS.has(node.type) ? [{ type: "paragraph", children: typed }] : typed;
      }
      if (child.type === "code" || child.type === "inlineCode") child.value = restore(child.value ?? "");
      walk(child);
      return [child];
    });
  };
  return (tree: Node): void => walk(tree);
}
