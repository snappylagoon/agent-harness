import type { Row } from "./Row";
import { ROWS as SessionsRows } from "./Sessions.rows";
import { ROWS as FilesRows } from "./Files.rows";
import { ROWS as SearchRows } from "./Search.rows";
import { ROWS as MemoryRows } from "./Memory.rows";
import { ROWS as ApprovalsRows } from "./Approvals.rows";
import { ROWS as InfoRows } from "./Info.rows";
import { ROWS as TurnsRows } from "./Turns.rows";
import { ROWS as QueueRows } from "./Queue.rows";
import { ROWS as AgentsRows } from "./Agents.rows";
import { ROWS as SkillsRows } from "./Skills.rows";
import { ROWS as ToolsRows } from "./Tools.rows";
import { ROWS as ToolGroupsRows } from "./ToolGroups.rows";
import { ROWS as BrowserProfilesRows } from "./BrowserProfiles.rows";
import { ROWS as McpRows } from "./Mcp.rows";
import { ROWS as MarketplaceRows } from "./Marketplace.rows";
import { ROWS as PluginsRows } from "./Plugins.rows";
import { ROWS as PluginDataRows } from "./PluginData.rows";
import { ROWS as TypesRows } from "./Types.rows";
import { ROWS as PromptsRows } from "./Prompts.rows";
import { ROWS as ModelsRows } from "./Models.rows";
import { ROWS as UsageRows } from "./Usage.rows";
import { ROWS as TraceRows } from "./Trace.rows";
import { ROWS as JobsRows } from "./Jobs.rows";
import { ROWS as ProjectsRows } from "./Projects.rows";
import { ROWS as FoldersRows } from "./Folders.rows";
import { ROWS as IssuesRows } from "./Issues.rows";
import { ROWS as AdminRows } from "./Admin.rows";
import { ROWS as HistoryRows } from "./History.rows";
import { ROWS as WatchRows } from "./Watch.rows";
import { ROWS as CommandsRows } from "./Commands.rows";
import { ROWS as AiRows } from "./Ai.rows";
import { ROWS as RunRows } from "./Run.rows";
import { ROWS as VersionsRows } from "./Versions.rows";
import { ROWS as TurnChangesRows } from "./TurnChanges.rows";

export const GROUPS: Record<string, readonly Row[]> = {
  Sessions: SessionsRows,
  Files: FilesRows,
  TurnChanges: TurnChangesRows,
  Search: SearchRows,
  Memory: MemoryRows,
  Approvals: ApprovalsRows,
  Info: InfoRows,
  Turns: TurnsRows,
  Queue: QueueRows,
  Agents: AgentsRows,
  Skills: SkillsRows,
  Tools: ToolsRows,
  ToolGroups: ToolGroupsRows,
  BrowserProfiles: BrowserProfilesRows,
  Mcp: McpRows,
  Marketplace: MarketplaceRows,
  Plugins: PluginsRows,
  PluginData: PluginDataRows,
  Types: TypesRows,
  Prompts: PromptsRows,
  Models: ModelsRows,
  Usage: UsageRows,
  Trace: TraceRows,
  Jobs: JobsRows,
  Projects: ProjectsRows,
  Folders: FoldersRows,
  Issues: IssuesRows,
  Admin: AdminRows,
  History: HistoryRows,
  Watch: WatchRows,
  Commands: CommandsRows,
  Ai: AiRows,
  Run: RunRows,
  Versions: VersionsRows,
};

/** Every command row of every group. */
export const ROWS: readonly Row[] = Object.values(GROUPS).flat();
