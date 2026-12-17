import {
  AiRole,
  CATALOG_CHECK,
  CATALOG_TOOLS,
  aiMessageModelText,
  shown,
} from "@agent-harness/core";
import type { AiCatalogSelection, AiMessage, CatalogCheckMode } from "@agent-harness/core";
import { OPERATIONS } from "@agent-harness/core";
import { catalogEntries, catalogLoaded, selectTools } from "../../Catalog";
import type { AiGraphStep } from "../../engine/Step";
import type { AiAgentContext } from "../../records/Context";
import type { AiCatalogSelected, AiSkillsSuggested, AiToolsLoaded } from "../../records/Catalog";
import {
  AiCatalogSelectedExtension,
  AiCatalogSelectedSchema,
  AiSkillsSuggestedSchema,
  AiToolsLoadedSchema,
  skillsLoadedIn,
  skillsSuggestedIn,
} from "../../records/Catalog";
import { latest } from "../../records/Messages";
import { SKILLS_TOOL, onDemand, skillSummary } from "../../SkillsTool";
import type { AiSkill } from "../../skills/Skill";
import type { CatalogueInput } from "../../operations/Chat";
import { AspectNode } from "./AspectNode";
import type { AspectInit } from "./AspectNode";
import { AiRead } from "./Read";

const SEPARATOR = "___";

/** The note: one `name: description` line per pick, and where to look for more. Names and descriptions only, never a body. */
export function skillsNote(skills: readonly AiSkill[]): string {
  const lines = skills.map((skill) => `- ${skill.name}: ${skillSummary(skill)}`);
  return [
    "Skills that may fit this request:",
    ...lines,
    `Not loaded. Call \`${SKILLS_TOOL}\` with a name to load it. ` +
      `\`${SKILLS_TOOL}\` op \`list\` finds other skills. \`${CATALOG_TOOLS.ListMcps}\` lists an MCP server's tools.`,
  ].join("\n");
}

/** What the call found, with the skills note it leaves (or none: the same picks as the latest turn's, or no skill). */
type CheckRecord = AiCatalogSelected | AiToolsLoaded | AiSkillsSuggested;

/**
 * Check the incoming request against what the model could load and has not (docs/specs/LAZY_CATALOG_PLAN.md, section 4), before
 * the turn's first model call: `graph.prepend(new CatalogCheck())`.
 *
 * One side call on the `catalogue.select` operation, over the unloaded tools of the catalog and the unloaded on-demand skills.
 * - **Tools it picks join the loaded set** (`selectTools`: the same checks as `load_tools`, so nothing the model could not load
 *   itself), from the first model call of the turn. A stored `AiToolsLoaded` record keeps them for the next turn.
 * - **Skills it picks are only shown**: a stored note, "Skills that may fit this request", with the name and description of each.
 *   The body is never put in the turn by the check; the model calls `skills` for the one it wants. The note is not stored again
 *   when the picks are the latest turn's.
 * - **Skipped, with no call,** when nothing is unloaded or `mode` is `off`. **A failure does not end the turn** (not `required`):
 *   the model still has `load_tools` and `skills`.
 */
export class CatalogCheck extends AspectNode<CatalogueInput, AiCatalogSelection, CheckRecord> {
  protected readonly operationId = OPERATIONS["catalogue.select"].id;
  readonly mode: CatalogCheckMode;
  private readonly guidance: string;

  constructor(init: AspectInit & { mode?: CatalogCheckMode; guidance?: string } = {}) {
    super(OPERATIONS["catalogue.select"].id, init, AiRead.Transcript);
    this.mode = init.mode ?? CATALOG_CHECK.Always;
    this.guidance = init.guidance ?? "";
  }

  /** The tools of the catalog that are not offered, and the on-demand skills whose body the model has not taken. */
  private unloaded(context: AiAgentContext, step: AiGraphStep): { tools: ReturnType<typeof catalogEntries>; skills: AiSkill[] } {
    const taken = skillsLoadedIn(context.messages);
    return {
      tools: catalogEntries(step.toolset).filter((entry) => !entry.loaded),
      skills: onDemand(context.skills).filter((skill) => !taken.has(skill.name)),
    };
  }

  protected override skips(context: AiAgentContext, step: AiGraphStep): boolean {
    // a turn resumed after an approval already has its record: the check is not run again
    if (this.mode === CATALOG_CHECK.Off || latest(context.turn.messages, AiCatalogSelectedExtension) !== null) {
      return true;
    }
    const left = this.unloaded(context, step);
    return left.tools.length === 0 && left.skills.length === 0;
  }

  protected chooseInput(messages: readonly AiMessage[], context: AiAgentContext, step: AiGraphStep): CatalogueInput | null {
    const index = messages.map((message) => message.role).lastIndexOf(AiRole.USER);
    const incoming = messages[index];
    if (incoming === undefined) {
      return null;
    }
    const left = this.unloaded(context, step);
    // how many messages before the incoming one it reads, and the most of each it is shown: the operation's options (the table's defaults)
    const options = this.optionsOf(context);
    const reads = (options["recent"] ?? OPERATIONS["catalogue.select"].optionDefaults.recent) as number;
    const chars = (options["recent_chars"] ?? OPERATIONS["catalogue.select"].optionDefaults.recent_chars) as number;
    const recent = messages
      .slice(Math.max(0, index - reads), index)
      .filter((message) => message.role === AiRole.USER || message.role === AiRole.ASSISTANT)
      .map((message) => [message.role === AiRole.USER ? "user" : "assistant", aiMessageModelText(message)] as const)
      .filter(([, text]) => text.trim() !== "")
      .map(([who, text]) => `${who}: ${shown(text, chars)}`);
    return {
      incoming: aiMessageModelText(incoming),
      tools: left.tools.map((entry) => ({
        server: entry.server,
        name: entry.name.startsWith(`${entry.server}${SEPARATOR}`) ? entry.name.slice(entry.server.length + SEPARATOR.length) : entry.name,
        description: entry.description,
      })),
      skills: left.skills.map((skill) => ({ name: skill.name, description: skillSummary(skill) })),
      loaded: catalogLoaded(step.toolset),
      recent,
      ...(this.guidance === "" ? {} : { guidance: this.guidance }),
    };
  }

  /** The skills note to store for these picks: none when they are the latest turn's picks, and an empty one when a turn picks none after a turn that did. */
  private noteFor(context: AiAgentContext, skills: readonly string[]): AiSkillsSuggested | null {
    const picked = [...new Set(skills)].sort();
    const before = skillsSuggestedIn(context.messages);
    if (before === null ? picked.length === 0 : before.picks.join("\n") === picked.join("\n")) {
      return null;
    }
    const named = new Map(onDemand(context.skills).map((skill) => [skill.name, skill] as const));
    const shownSkills = picked.flatMap((name) => named.get(name) ?? []);
    return AiSkillsSuggestedSchema.parse({ picks: picked, text: shownSkills.length === 0 ? "" : skillsNote(shownSkills) });
  }

  protected async record(result: AiCatalogSelection, step: AiGraphStep, context: AiAgentContext): Promise<CheckRecord[]> {
    const note = this.noteFor(context, result.skills);
    const names = result.tools.map((tool) => `${tool.server}${SEPARATOR}${tool.name}`);
    const selected = selectTools(step.toolset, names, OPERATIONS["catalogue.select"].id);
    const records: CheckRecord[] = [
      AiCatalogSelectedSchema.parse({
        node: this.name,
        skills: result.skills,
        tools: selected.added,
        reason: result.reason,
        address: result.address,
        usage: result.usage,
      }),
    ];
    if (selected.added.length > 0) {
      records.push(AiToolsLoadedSchema.parse({ tools: selected.added, by: OPERATIONS["catalogue.select"].id }));
    }
    if (note !== null) {
      records.push(note);
    }
    return records;
  }
}
