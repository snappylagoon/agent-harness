import { XMLParser } from "fast-xml-parser";

import { FileExtractionCode, FileExtractionError } from "@agent-harness/sessions/files/Extractor";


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
  transformTagName: (name: string) => name.slice(name.indexOf(":") + 1),
});

const DTD = /<!\s*(DOCTYPE|ENTITY)/i;

const CHARACTER_REFERENCE = /&#(x[0-9a-f]+|\d+);/gi;
const SPECIAL: Record<number, string> = { 34: "&quot;", 38: "&amp;", 39: "&apos;", 60: "&lt;", 62: "&gt;" };

function characterOf(_whole: string, body: string): string {
  const code = body[0] === "x" || body[0] === "X" ? Number.parseInt(body.slice(1), 16) : Number.parseInt(body, 10);
  if (!Number.isFinite(code) || code > 0x10ffff || (code < 0x20 && code !== 9 && code !== 10 && code !== 13) || (code >= 0xd800 && code <= 0xdfff)) {
    return "";
  }
  return SPECIAL[code] ?? String.fromCodePoint(code);
}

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

export function tagOf(node: XNode): string | undefined {
  return Object.keys(node).find((key) => key !== ATTRIBUTES && key !== "#text");
}

export function childrenOf(node: XNode): XNode[] {
  const tag = tagOf(node);
  const kids = tag === undefined ? undefined : node[tag];
  return Array.isArray(kids) ? (kids as XNode[]) : [];
}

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

export function child(node: XNode, tag: string): XNode | undefined {
  return childrenOf(node).find((kid) => tagOf(kid) === tag);
}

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

export function allText(node: XNode): string {
  const own = textOfNode(node);
  return own !== undefined ? own : childrenOf(node).map(allText).join("");
}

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
