import { XMLParser } from "fast-xml-parser";

import { FileExtractionCode, FileExtractionError } from "@agent-harness/sessions/files/Extractor";

// Office XML as an ordered tree. A DTD is never read: Office parts have none, and a DOCTYPE or an ENTITY is how external
// entities and "billion laughs" expansions are written, so a part that has one is refused before the parser sees it.
// What is left is the five predefined entities and character references, which cannot expand.

/** One node of the ordered tree: `{ tag: children }` for an element (plus `":@"` for attributes), `{ "#text": string }` for text. */
export type XNode = Record<string, unknown>;

const PARSER = new XMLParser({
  preserveOrder: true,
  ignoreAttributes: false,
  attributeNamePrefix: "",
  trimValues: false,
  parseTagValue: false,
  parseAttributeValue: false,
  processEntities: true,
  htmlEntities: false,
  // Prefixes of tags go (`w:p` is `p`); those of attributes stay (`r:id` is not `id`).
  transformTagName: (name: string) => name.slice(name.indexOf(":") + 1),
});

const DTD = /<!\s*(DOCTYPE|ENTITY)/i;

// The parser leaves `&#65;` alone, so character references are resolved here; the five characters XML itself uses stay entities.
const CHARACTER_REFERENCE = /&#(x[0-9a-f]+|\d+);/gi;
const SPECIAL: Record<number, string> = { 34: "&quot;", 38: "&amp;", 39: "&apos;", 60: "&lt;", 62: "&gt;" };

function characterOf(_whole: string, body: string): string {
  const code = body[0] === "x" || body[0] === "X" ? Number.parseInt(body.slice(1), 16) : Number.parseInt(body, 10);
  if (!Number.isFinite(code) || code > 0x10ffff || (code < 0x20 && code !== 9 && code !== 10 && code !== 13) || (code >= 0xd800 && code <= 0xdfff)) {
    return "";
  }
  return SPECIAL[code] ?? String.fromCodePoint(code);
}

/** Parse an XML part, or throw `corrupt` (a DTD, an entity declaration, not well-formed, nested too deep). */
export function parseXml(text: string, part: string): XNode[] {
  if (DTD.test(text)) {
    throw new FileExtractionError(FileExtractionCode.Corrupt, `${part} declares a DTD or an entity, which is not read`);
  }
  try {
    return PARSER.parse(text.replace(CHARACTER_REFERENCE, characterOf)) as XNode[];
  } catch (error) {
    if (error instanceof RangeError) {
      throw new FileExtractionError(FileExtractionCode.LimitExceeded, `${part} is nested too deep`, "maxUnzippedBytes");
    }
    throw new FileExtractionError(FileExtractionCode.Corrupt, `${part} is not well-formed XML`);
  }
}

const ATTRIBUTES = ":@";

/** The element name of a node, or undefined for a text node. */
export function tagOf(node: XNode): string | undefined {
  return Object.keys(node).find((key) => key !== ATTRIBUTES && key !== "#text");
}

export function childrenOf(node: XNode): XNode[] {
  const tag = tagOf(node);
  const kids = tag === undefined ? undefined : node[tag];
  return Array.isArray(kids) ? (kids as XNode[]) : [];
}

/** An attribute by its full name (`r:id`) or, failing that, by its local name (`val` finds `w:val`). */
export function attrOf(node: XNode, name: string): string | undefined {
  const attributes = node[ATTRIBUTES] as Record<string, string> | undefined;
  if (attributes === undefined) {
    return undefined;
  }
  const exact = attributes[name];
  if (exact !== undefined) {
    return exact;
  }
  const key = Object.keys(attributes).find((candidate) => candidate.endsWith(`:${name}`));
  return key === undefined ? undefined : attributes[key];
}

export function textOfNode(node: XNode): string | undefined {
  const text = node["#text"];
  return typeof text === "string" ? text : undefined;
}

/** The first child element of a node with this tag. */
export function child(node: XNode, tag: string): XNode | undefined {
  return childrenOf(node).find((kid) => tagOf(kid) === tag);
}

/** Every descendant element with this tag, in document order (it does not look inside a match). */
export function descendants(nodes: readonly XNode[], tag: string): XNode[] {
  const found: XNode[] = [];
  const visit = (list: readonly XNode[]): void => {
    for (const node of list) {
      if (tagOf(node) === tag) {
        found.push(node);
      } else {
        visit(childrenOf(node));
      }
    }
  };
  visit(nodes);
  return found;
}

/** Every character data under a node, joined. */
export function allText(node: XNode): string {
  const own = textOfNode(node);
  return own !== undefined ? own : childrenOf(node).map(allText).join("");
}

/** The relationship targets of a `.rels` part: id to target path, resolved against the folder of the part that owns it. */
export function relationships(text: string | undefined, ownerFolder: string): Map<string, { target: string; type: string }> {
  const map = new Map<string, { target: string; type: string }>();
  if (text === undefined) {
    return map;
  }
  for (const rel of descendants(parseXml(text, "relationships"), "Relationship")) {
    const id = attrOf(rel, "Id");
    const target = attrOf(rel, "Target");
    if (id !== undefined && target !== undefined && attrOf(rel, "TargetMode") !== "External") {
      map.set(id, { target: resolvePath(ownerFolder, target), type: attrOf(rel, "Type") ?? "" });
    }
  }
  return map;
}

/** `folder` + a relative or absolute target, with `..` folded; never leaves the archive root. */
export function resolvePath(folder: string, target: string): string {
  const parts = target.startsWith("/") ? [] : folder.split("/").filter((part) => part !== "");
  for (const part of target.split("/")) {
    if (part === "..") {
      parts.pop();
    } else if (part !== "." && part !== "") {
      parts.push(part);
    }
  }
  return parts.join("/");
}
