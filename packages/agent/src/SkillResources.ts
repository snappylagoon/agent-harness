
import { SKILL_RESOURCE_KINDS, type SkillResourceKind } from "@agent-harness/core/CatalogNames";
import type { AiSkill } from "./skills/Skill";
import type { AiToolSet } from "./tools/Toolset";

export const MAX_TAKEN_CONVERSATIONS = 64;

export class SkillsTaken {
  private readonly held = new Map<string, Set<string>>();
  private readonly toolsets = new Map<string, AiToolSet>();

  bind(conversationId: string | null, names: Iterable<string>): void {
    const key = conversationId ?? "";
    this.held.delete(key);
    this.held.set(key, new Set(names));
    while (this.held.size > MAX_TAKEN_CONVERSATIONS) {
      const oldest = this.held.keys().next().value as string;
      this.held.delete(oldest);
      this.toolsets.delete(oldest);
    }
  }

  bindToolset(conversationId: string | null, toolset: AiToolSet): void {
    const key = conversationId ?? "";
    this.toolsets.delete(key);
    this.toolsets.set(key, toolset);
    while (this.toolsets.size > MAX_TAKEN_CONVERSATIONS) {
      this.toolsets.delete(this.toolsets.keys().next().value as string);
    }
  }

  toolset(conversationId: string | null): AiToolSet | undefined {
    return this.toolsets.get(conversationId ?? "");
  }

  add(conversationId: string | null, name: string): void {
    const key = conversationId ?? "";
    const names = this.held.get(key) ?? new Set<string>();
    names.add(name);
    this.held.set(key, names);
  }

  has(conversationId: string | null, name: string): boolean {
    return this.held.get(conversationId ?? "")?.has(name) ?? false;
  }

  names(conversationId: string | null): readonly string[] {
    return [...(this.held.get(conversationId ?? "") ?? [])];
  }
}

export const SKILL_RESOURCE_PAGE_CHARS = 256 * 1024;
export const LIST_SKILLS_MAX = 100;
const LIST_SKILLS_DEFAULT = 50;

const KIND_OF_SEGMENT: Record<string, SkillResourceKind> = {
  references: SKILL_RESOURCE_KINDS.Reference,
  assets: SKILL_RESOURCE_KINDS.Asset,
  scripts: SKILL_RESOURCE_KINDS.Script,
};

export function resourceKind(path: string): SkillResourceKind {
  const first = path.split("/")[0] ?? "";
  return path.includes("/") ? (KIND_OF_SEGMENT[first] ?? SKILL_RESOURCE_KINDS.Other) : SKILL_RESOURCE_KINDS.Other;
}

export function resourceCounts(skill: AiSkill): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const path of Object.keys(skill.files)) {
    const kind = resourceKind(path);
    counts[kind] = (counts[kind] ?? 0) + 1;
  }
  return Object.fromEntries(
    Object.values(SKILL_RESOURCE_KINDS)
      .filter((k) => counts[k] !== undefined)
      .map((k) => [k, counts[k] as number]),
  );
}

const isText = (content: string): boolean => !content.includes("\u0000");
const bytes = (content: string): number => Buffer.byteLength(content, "utf8");
const byName = (a: AiSkill, b: AiSkill): number => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

function escapes(path: string): boolean {
  const normal = path.replaceAll("\\", "/");
  return normal.startsWith("/") || /^[a-zA-Z]:/.test(normal) || normal.split("/").includes("..");
}

function nearest(path: string, paths: readonly string[]): string[] {
  const last = (path.split("/").pop() ?? path).toLowerCase();
  const near = paths.filter((p) => p.toLowerCase().includes(last) || last.includes((p.split("/").pop() ?? p).toLowerCase()));
  return (near.length > 0 ? near : paths).slice(0, 5);
}

export function listSkillsText(skills: readonly AiSkill[], taken: SkillsTaken, conversationId: string | null, args: { readonly query?: string; readonly offset?: number; readonly limit?: number }): string {
  const sorted = [...skills].sort(byName);
  const needle = (args.query ?? "").trim().toLowerCase();
  const matches = sorted.filter((s) => needle === "" || `${s.name}\n${s.description}`.toLowerCase().includes(needle));
  const start = args.offset ?? 0;
  const size = Math.min(args.limit ?? LIST_SKILLS_DEFAULT, LIST_SKILLS_MAX);
  const page = matches.slice(start, start + size);
  const rows = page.map((s) => ({
    name: s.name,
    description: s.whenToUse === null ? s.description : `${s.description} ${s.whenToUse}`.trim(),
    resources: resourceCounts(s),
    loaded: taken.has(conversationId, s.name),
  }));
  const end = start + page.length;
  const more = end < matches.length ? ` Call again with offset ${end} for the rest.` : "";
  return JSON.stringify({ total: matches.length, offset: start, skills: rows, note: `Showing ${page.length} of ${matches.length}.${more}` });
}

export function skillFileText(skills: readonly AiSkill[], name: string, path: string | undefined, offset: number | undefined): string {
  const named = new Map(skills.map((s) => [s.name, s] as const));
  const skill = named.get(name);
  if (skill === undefined) {
    return `No skill named '${name}'. Available: ${[...named.keys()].sort().join(", ") || "none"}.`;
  }
  const paths = Object.keys(skill.files).sort();
  if (path === undefined || path === "") {
    const rows = paths.map((p) => ({ path: p, kind: resourceKind(p), size: bytes(skill.files[p] as string) }));
    return JSON.stringify({ skill: name, resources: rows });
  }
  if (escapes(path)) {
    return `The path '${path}' leaves the directory of the skill '${name}' and is refused. Its files: ${paths.join(", ") || "none"}.`;
  }
  const wanted = path.replaceAll("\\", "/").replace(/^\.\//, "");
  const content = skill.files[wanted];
  if (content === undefined) {
    return `The skill '${name}' has no file '${path}'. Nearest: ${nearest(wanted, paths).join(", ") || "none (it ships no files)"}.`;
  }
  if (!isText(content)) {
    return `'${wanted}' is not text (${resourceKind(wanted)}, ${bytes(content)} bytes); its content is not returned.`;
  }
  const start = offset ?? 0;
  const page = content.slice(start, start + SKILL_RESOURCE_PAGE_CHARS);
  const end = start + page.length;
  return end < content.length ? `${page}\n\n[more: characters ${start} to ${end} of ${content.length}; call again with offset ${end}]` : page;
}
