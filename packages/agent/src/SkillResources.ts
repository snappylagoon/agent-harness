/**
 * The skill tools that look things up: `list_skills` (the catalog of skills, searchable) and `skill_resource` (the files a skill
 * ships, read as text without running anything). Both are the agent's own, `read`, never asked about (docs/specs/LAZY_CATALOG_PLAN.md, section 7).
 * They read the skills the agent holds, so a skill the model may not see (not on demand, `disable-model-invocation`) is not here.
 */

import { z } from "zod";

import { CATALOG_TOOLS, SKILL_RESOURCE_KINDS, type SkillResourceKind } from "@agent-harness/core";
import type { AiSkill } from "./skills/Skill";
import { AiToolAccess } from "./tools/Contract";
import { LocalRuntime } from "./tools/Local";

/** The most conversations whose taken skills are held. */
export const MAX_TAKEN_CONVERSATIONS = 64;

/**
 * The skills whose body the model has taken, **per conversation**: a turn binds the set its transcript shows (`skillsLoadedIn`), so it
 * is right after a resume and never shared with another conversation, and the `skills` tool adds to it during the turn.
 * Bounded: the conversation least recently bound goes when more than `MAX_TAKEN_CONVERSATIONS` are held.
 */
export class SkillsTaken {
  private readonly held = new Map<string, Set<string>>();

  /** Replace what a conversation has taken with what its transcript shows. */
  bind(conversationId: string | null, names: Iterable<string>): void {
    const key = conversationId ?? "";
    this.held.delete(key);
    this.held.set(key, new Set(names));
    while (this.held.size > MAX_TAKEN_CONVERSATIONS) {
      this.held.delete(this.held.keys().next().value as string);
    }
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
}

/** The most text of one file a call returns (the loader's per-file cap); a longer file is read in pages with `offset`. */
export const SKILL_RESOURCE_PAGE_CHARS = 256 * 1024;
/** The most skills one `list_skills` page holds. */
export const LIST_SKILLS_MAX = 100;
const LIST_SKILLS_DEFAULT = 50;

const KIND_OF_SEGMENT: Record<string, SkillResourceKind> = {
  references: SKILL_RESOURCE_KINDS.Reference,
  assets: SKILL_RESOURCE_KINDS.Asset,
  scripts: SKILL_RESOURCE_KINDS.Script,
};

/** The kind of a resource, from the first segment of its path. */
export function resourceKind(path: string): SkillResourceKind {
  const first = path.split("/")[0] ?? "";
  return path.includes("/") ? (KIND_OF_SEGMENT[first] ?? SKILL_RESOURCE_KINDS.Other) : SKILL_RESOURCE_KINDS.Other;
}

/** How many resources a skill ships, by kind (kinds with none are left out), in a fixed order. */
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

/** A path that leaves the skill's directory: absolute, drive-lettered, or with a `..` segment. */
function escapes(path: string): boolean {
  const normal = path.replaceAll("\\", "/");
  return normal.startsWith("/") || /^[a-zA-Z]:/.test(normal) || normal.split("/").includes("..");
}

/** Up to five paths that share a name part with `path`, else the first five. */
function nearest(path: string, paths: readonly string[]): string[] {
  const last = (path.split("/").pop() ?? path).toLowerCase();
  const near = paths.filter((p) => p.toLowerCase().includes(last) || last.includes((p.split("/").pop() ?? p).toLowerCase()));
  return (near.length > 0 ? near : paths).slice(0, 5);
}

/**
 * The runtime of `list_skills` and `skill_resource` over `skills`. `taken` holds, per conversation, the skill names whose body the model
 * has taken (a turn binds it from the transcript; the `skills` tool adds to it).
 */
export function skillLookupRuntime(skills: readonly AiSkill[], taken: SkillsTaken = new SkillsTaken()): LocalRuntime {
  const sorted = [...skills].sort(byName);
  const named = new Map(sorted.map((s) => [s.name, s] as const));
  const runtime = new LocalRuntime();
  runtime.tool({
    name: CATALOG_TOOLS.ListSkills,
    description:
      "List the skills you can load, by name, with their description, how many resources (references, assets, scripts) each ships, and whether it is loaded. " +
      "`query` keeps the skills whose name or description contains it (case-insensitive). Sorted by name; page with `offset` and `limit`.",
    access: AiToolAccess.Read,
    timeoutSeconds: 10,
    input: z.object({ query: z.string().optional(), offset: z.number().int().min(0).optional(), limit: z.number().int().min(1).optional() }),
    run: ({ query, offset, limit }, context): string => {
      const needle = (query ?? "").trim().toLowerCase();
      const matches = sorted.filter((s) => needle === "" || `${s.name}\n${s.description}`.toLowerCase().includes(needle));
      const start = offset ?? 0;
      const size = Math.min(limit ?? LIST_SKILLS_DEFAULT, LIST_SKILLS_MAX);
      const page = matches.slice(start, start + size);
      const rows = page.map((s) => ({
        name: s.name,
        description: s.whenToUse === null ? s.description : `${s.description} ${s.whenToUse}`.trim(),
        resources: resourceCounts(s),
        loaded: taken.has(context.conversationId, s.name),
      }));
      const end = start + page.length;
      const more = end < matches.length ? ` Call again with offset ${end} for the rest.` : "";
      return JSON.stringify({ total: matches.length, offset: start, skills: rows, note: `Showing ${page.length} of ${matches.length}.${more}` });
    },
  });
  runtime.tool({
    name: CATALOG_TOOLS.SkillResource,
    description:
      "List the files a skill ships (no `path`: path, kind, size), or read one as text (with `path`), whether the skill is loaded or not. " +
      "A script is returned as text and never run. A long file is returned in pages: pass `offset` for the next one.",
    access: AiToolAccess.Read,
    timeoutSeconds: 10,
    input: z.object({ skill: z.string(), path: z.string().optional(), offset: z.number().int().min(0).optional() }),
    run: ({ skill: name, path, offset }): string => {
      const skill = named.get(name);
      if (skill === undefined) {
        return `No skill named '${name}'. Available: ${[...named.keys()].join(", ") || "none"}.`;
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
    },
  });
  return runtime;
}
