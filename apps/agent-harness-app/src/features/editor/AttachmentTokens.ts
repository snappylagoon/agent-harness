export const AttachmentTokenKind = { Image: "Image", File: "File" } as const;
export type AttachmentTokenKind = (typeof AttachmentTokenKind)[keyof typeof AttachmentTokenKind];

export const AttachmentScheme = { Image: "image", Attachment: "attachment" } as const;
export type AttachmentScheme = (typeof AttachmentScheme)[keyof typeof AttachmentScheme];

export type AttachmentTokenSpec =
  | number
  | { readonly number: number; readonly kind: AttachmentTokenKind }
  | { readonly id: string; readonly name: string; readonly kind: AttachmentTokenKind };

const LEGACY_TOKEN = /\[(Image|File) #(\d+)\]/g;
const LINK_TOKEN = /\[((?:\\.|[^[\]\r\n])+)\]\((image|orca-image|agh-image|attachment|agh-attachment|agh-file):([A-Za-z0-9._:-]{1,200})\)/g;
const COMBINED_TOKEN = /\[((?:\\.|[^[\]\r\n])+)\]\((image|orca-image|agh-image|attachment|agh-attachment|agh-file):([A-Za-z0-9._:-]{1,200})\)|\[(Image|File) #(\d+)\]/g;

export const encodeLinkLabel = (label: string): string => label.replace(/[\r\n]+/g, " ").replace(/([[\]\\])/g, "\\$1");
export const decodeLinkLabel = (raw: string): string => raw.replace(/\\([[\]\\])/g, "$1");

export const tokenPattern = (): RegExp => new RegExp(COMBINED_TOKEN.source, "g");
export const linkTokenPattern = (): RegExp => new RegExp(LINK_TOKEN.source, "g");

export const isImageScheme = (scheme: string): boolean => scheme === "image" || scheme === "orca-image" || scheme === "agh-image";

export const tokenText = (number: number, kind: AttachmentTokenKind = AttachmentTokenKind.Image): string => `[${kind} #${number}]`;

export function attachmentLinkToken(id: string, name: string, kind: AttachmentTokenKind = AttachmentTokenKind.File): string {
  return kind === AttachmentTokenKind.Image
    ? `[Image](${AttachmentScheme.Image}:${id})`
    : `[${encodeLinkLabel(name || "File")}](${AttachmentScheme.Attachment}:${id})`;
}

export type ParsedAttachmentMatch =
  | { readonly mode: "link"; readonly kind: AttachmentTokenKind; readonly id: string; readonly label: string }
  | { readonly mode: "legacy"; readonly kind: AttachmentTokenKind; readonly number: number };

export function parseAttachmentMatch(match: RegExpExecArray): ParsedAttachmentMatch {
  const rawLabel = match[1];
  const scheme = match[2];
  const id = match[3];
  if (rawLabel !== undefined && scheme !== undefined && id !== undefined) {
    return {
      mode: "link",
      kind: isImageScheme(scheme) ? AttachmentTokenKind.Image : AttachmentTokenKind.File,
      id,
      label: decodeLinkLabel(rawLabel),
    };
  }
  return {
    mode: "legacy",
    kind: (match[4] as AttachmentTokenKind | undefined) ?? AttachmentTokenKind.Image,
    number: Number(match[5]),
  };
}

export type Insertion = { readonly insert: string; readonly caret: number };

const formatSpec = (spec: AttachmentTokenSpec): string => {
  if (typeof spec === "number") return tokenText(spec, AttachmentTokenKind.Image);
  if ("id" in spec) return attachmentLinkToken(spec.id, spec.name, spec.kind);
  return tokenText(spec.number, spec.kind);
};

export function tokenInsertion(text: string, from: number, to: number, specs: readonly AttachmentTokenSpec[]): Insertion {
  const before = text.slice(0, from);
  const after = text.slice(to);
  const lead = before !== "" && !/\s$/.test(before) ? " " : "";
  const trail = /^\s/.test(after) ? "" : " ";
  const insert = lead + specs.map(formatSpec).join(" ") + trail;
  return { insert, caret: from + insert.length };
}

export function renumber(text: string, removed: readonly number[]): string {
  return text.replace(new RegExp(LEGACY_TOKEN.source, "g"), (token, kind: string, digits: string) => {
    const number = Number(digits);
    const shift = removed.filter((gone) => gone < number).length;
    return shift === 0 ? token : tokenText(number - shift, kind as AttachmentTokenKind);
  });
}

export function removeAttachmentToken(text: string, number: number): string {
  const one = new RegExp(`( ?)\\[(?:Image|File) #${number}\\]( ?)`, "g");
  return renumber(text.replace(one, (_token, lead: string, trail: string) => (lead !== "" && trail !== "" ? " " : "")), [number]);
}

const escapeRegex = (raw: string): string => raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function removeAttachmentById(text: string, id: string): string {
  const pattern = new RegExp(`( ?)\\[(?:\\\\.|[^[\\]\\r\\n])+\\]\\((?:image|orca-image|agh-image|attachment|agh-attachment|agh-file):${escapeRegex(id)}\\)( ?)`, "g");
  return text.replace(pattern, (_token, lead: string, trail: string) => (lead !== "" && trail !== "" ? " " : ""));
}

export function remapAttachmentIds(text: string, idMap: ReadonlyMap<string, string>): string {
  if (idMap.size === 0) return text;
  return text.replace(linkTokenPattern(), (whole, rawLabel: string, scheme: string, id: string) => {
    const mapped = idMap.get(id);
    return mapped === undefined ? whole : `[${rawLabel}](${scheme}:${mapped})`;
  });
}
