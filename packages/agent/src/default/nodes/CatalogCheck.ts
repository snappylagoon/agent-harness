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
import { wrapUpReached } from "../../engine/Budget";
import type { AiGraphStep } from "../../engine/Step";
import { aiGraphStepNow } from "../../engine/Step";
import type { AiAgentContext } from "../../records/Context";
import type { OperationRun } from "@agent-harness/core";
import type { AiCatalogSelected, AiSkillsSuggested, AiToolsLoaded } from "../../records/Catalog";
import {
  CatalogSkipped,
  AiCatalogSelectedExtension,
  AiCatalogSelectedSchema,
  AiSkillsSuggestedSchema,
  AiToolsLoadedSchema,
  skillsLoadedIn,
  skillsSuggestedIn,
} from "../../records/Catalog";
import { latest } from "../../records/Messages";
import { SKILLS_TOOL, onDemand, skillSummary, visibleSkills } from "../../SkillsTool";
import type { AiSkill } from "../../skills/Skill";
import type { CatalogueInput } from "../../operations/Chat";
import { AspectNode } from "./AspectNode";
import type { AspectInit } from "./AspectNode";
import { AiRead } from "./Read";

const SEPARATOR = "___";

export function skillsNote(skills: readonly AiSkill[]): string {
  const lines = skills.map((skill) => `- ${skill.name}: ${skillSummary(skill)}`);
  return [
    "Skills that may fit this request:",
    ...lines,
    `Not loaded. Call \`${SKILLS_TOOL}\` with a name to load it. ` +
      `\`${SKILLS_TOOL}\` op \`list\` finds other skills. \`${CATALOG_TOOLS.ListMcps}\` lists an MCP server's tools.`,
  ].join("\n");
}

const loadedNames = (step: AiGraphStep): ReadonlySet<string> => new Set(step.toolset.specs.keys());

export const CatalogPicks = {
  ToolsAndSkills: "tools_and_skills",
  Skills: "skills",
} as const;
export type CatalogPicks = (typeof CatalogPicks)[keyof typeof CatalogPicks];

type CheckRecord = AiCatalogSelected | AiToolsLoaded | AiSkillsSuggested;

export class CatalogCheck extends AspectNode<CatalogueInput, AiCatalogSelection, CheckRecord> {
  protected readonly operationId = OPERATIONS["catalogue.select"].id;
  readonly mode: CatalogCheckMode;
  private readonly guidance: string;
  private readonly picks: CatalogPicks;

  constructor(init: AspectInit & { mode?: CatalogCheckMode; guidance?: string; picks?: CatalogPicks } = {}) {
    super(OPERATIONS["catalogue.select"].id, init, AiRead.Transcript);
    this.mode = init.mode ?? CATALOG_CHECK.Always;
    this.guidance = init.guidance ?? "";
    this.picks = init.picks ?? CatalogPicks.ToolsAndSkills;
  }

  private unloaded(context: AiAgentContext, step: AiGraphStep): { tools: ReturnType<typeof catalogEntries>; skills: AiSkill[] } {
    const taken = skillsLoadedIn(context.messages);
    return {
      tools: this.picks === CatalogPicks.Skills ? [] : catalogEntries(step.toolset).filter((entry) => !entry.loaded && step.toolset.catalog.get(entry.name)?.viaSkill !== true),
      skills: visibleSkills(onDemand(context.skills), loadedNames(step)).filter((skill) => !taken.has(skill.name)),
    };
  }

  protected override skips(context: AiAgentContext, step: AiGraphStep): boolean {
    if (this.mode === CATALOG_CHECK.Off || wrapUpReached(context, aiGraphStepNow(step)) || latest(context.turn.messages, AiCatalogSelectedExtension) !== null) {
      return true;
    }
    const left = this.unloaded(context, step);
    return left.tools.length === 0 && left.skills.length === 0;
  }

  private entryName(entry: { readonly server: string; readonly name: string }): string {
    return entry.name.startsWith(`${entry.server}${SEPARATOR}`) ? entry.name : `${entry.server}${SEPARATOR}${entry.name}`;
  }

  /**
   * Few entries: no model call. Transition table (per turn, once; skips() runs first):
   *   mode off | catalog_selected exists | 0 entries -> no record
   *   limit > 0 and 1..limit entries                 -> record skipped few_entries, all taken
   *   otherwise                                      -> model pick (record with durationMs)
   */
  protected override shortcut(context: AiAgentContext, step: AiGraphStep): readonly CheckRecord[] | null {
    const limit = (this.optionsOf(context)["skip_when_at_most"] ?? OPERATIONS["catalogue.select"].optionDefaults.skip_when_at_most) as number;
    const left = this.unloaded(context, step);
    const count = left.tools.length + left.skills.length;
    if (limit <= 0 || count === 0 || count > limit) {
      return null;
    }
    const skills = left.skills.map((skill) => skill.name);
    const note = this.noteFor(context, step, skills);
    const selected = this.picks === CatalogPicks.Skills ? { added: [] } : selectTools(step.toolset, left.tools.map((entry) => this.entryName(entry)), OPERATIONS["catalogue.select"].id);
    const records: CheckRecord[] = [
      AiCatalogSelectedSchema.parse({ node: this.name, skills, tools: selected.added, reason: "", skipped: CatalogSkipped.FewEntries }),
    ];
    if (selected.added.length > 0) {
      records.push(AiToolsLoadedSchema.parse({ tools: selected.added, by: OPERATIONS["catalogue.select"].id }));
    }
    if (note !== null) {
      records.push(note);
    }
    return records;
  }

  protected chooseInput(messages: readonly AiMessage[], context: AiAgentContext, step: AiGraphStep): CatalogueInput | null {
    const index = messages.map((message) => message.role).lastIndexOf(AiRole.USER);
    const incoming = messages[index];
    if (incoming === undefined) {
      return null;
    }
    const left = this.unloaded(context, step);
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

  private noteFor(context: AiAgentContext, step: AiGraphStep, skills: readonly string[]): AiSkillsSuggested | null {
    const picked = [...new Set(skills)].sort();
    const before = skillsSuggestedIn(this.picks === CatalogPicks.Skills ? context.turn.messages : context.messages);
    if (before === null ? picked.length === 0 : before.picks.join("\n") === picked.join("\n")) {
      return null;
    }
    const named = new Map(visibleSkills(onDemand(context.skills), loadedNames(step)).map((skill) => [skill.name, skill] as const));
    const shownSkills = picked.flatMap((name) => named.get(name) ?? []);
    return AiSkillsSuggestedSchema.parse({ picks: picked, text: shownSkills.length === 0 ? "" : skillsNote(shownSkills) });
  }

  protected async record(result: AiCatalogSelection, step: AiGraphStep, context: AiAgentContext, run: OperationRun): Promise<CheckRecord[]> {
    const note = this.noteFor(context, step, result.skills);
    const names = result.tools.map((tool) => `${tool.server}${SEPARATOR}${tool.name}`);
    const selected = this.picks === CatalogPicks.Skills ? { added: [] } : selectTools(step.toolset, names.filter((name) => step.toolset.catalog.get(name)?.viaSkill !== true), OPERATIONS["catalogue.select"].id);
    const records: CheckRecord[] = [
      AiCatalogSelectedSchema.parse({
        node: this.name,
        skills: result.skills,
        tools: selected.added,
        reason: result.reason,
        address: result.address,
        usage: result.usage,
        durationMs: Math.max(0, (run.finishedAt ?? run.startedAt).getTime() - run.startedAt.getTime()),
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
