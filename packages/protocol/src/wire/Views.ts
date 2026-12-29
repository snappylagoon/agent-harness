import { SubAgentExecution } from "../SubAgentExecution";
import { MilestoneState } from "../MilestoneState";
import { z } from "zod";

import { CALL_ERROR_KINDS, CAUSE_CATEGORIES, CAUSE_CODES } from "./Errors";
import { Count, DateOnly, Id, IsoInstant, Money, OpenMap, StringMap, Timestamp } from "./Primitives";
import { UsageCallKind, UsageCategory, UsagePart } from "../UsageCategory";
import { AttentionTier } from "../AttentionTier";
import { SessionActivity } from "../SessionActivity";
import { AssignmentState, AssignmentStateCause } from "../AssignmentState";
import { LINEAGE_KINDS, LINEAGE_ORIGINS } from "../Lineage";
import { STATUS_FRESHNESSES } from "../StatusFreshness";
import { TASK_FOLDER_PHASES } from "../TaskFolderPhase";
import { DOCUMENT_KINDS, VERSION_SOURCES } from "../Versions";
import { ISSUE_ACTOR_KINDS, ISSUE_CLOSE_REASONS, ISSUE_EVENT_KINDS, ISSUE_LINK_ROLES, ISSUE_STATES } from "./Issues";
import { FORGE_IDS, PROJECT_KINDS, PROVIDER_IDS, PROJECT_REPO_KINDS, PROJECT_REPO_PROBES, PROJECT_REPO_SOURCES, PROJECT_ROLES } from "./Projects";
import { verbatim } from "./Verbatim";
import { TEXT_SOURCE_KINDS } from "../TextSourceKind";
import { TERMINAL_CWD_SOURCES, TERMINAL_OPENERS, TERMINAL_SHELL_KINDS, TERMINAL_STATUSES } from "./Terminals";
import { REQUEST_ORIGIN_KINDS } from "../RequestOrigin";


const str = z.string();
const nstr = z.string().nullable();
const int = z.number().int();
const ts = Timestamp;
const nts = Timestamp.nullable();


export const CallerKind = z.enum(["user", "service"]);
export const SessionState = z.enum(["active", "suspended", "closed"]);
export const BranchReason = z.enum(["root", "regenerate", "edit"]);
export const TURN_STATES = ["pending", "running", "awaiting_approval", "awaiting_input", "awaiting_tool", "final_answer", "exhausted", "failed", "canceled", "timed_out"] as const;
export const TURN_TRIGGERS = ["job_result", "restart_continuation"] as const;
export const TurnState = z.enum(TURN_STATES);
export const TERMINAL_TURN_STATES = ["final_answer", "exhausted", "failed", "canceled", "timed_out"] as const;
export const ToolCallState = z.enum(["pending", "awaiting_reply", "replied", "running", "succeeded", "failed", "denied", "canceled"]);
export const RequestKind = z.enum(["message", "steer", "answer"]);
export const RequestDisposition = z.enum(["next_turn", "inject", "redirect"]);
export const RequestState = z.enum(["queued", "applied", "coalesced", "withdrawn", "expired", "dropped"]);
export const FileIngestState = z.enum(["pending", "extracting", "ready", "failed", "unsupported", "skipped"]);
export const FileUnitKind = z.enum(["page", "slide", "sheet", "section", "text"]);
export const MemoryOrigin = z.enum(["extracted", "manual", "edited"]);
export const MemoryVisibility = z.enum(["owner", "tenant"]);
export const MemoryLabelPurpose = z.enum(["category", "tag"]);
export const MemoryLabelOrigin = z.enum(["seed", "user", "model"]);
export const AnswerOutcome = z.enum(["answered", "declined"]);
export const AnswerDuration = z.enum(["once", "turn", "session"]);
export const JobState = z.enum(["running", "succeeded", "failed", "canceled", "lost"]);
export const JobDelivery = z.enum(["steered", "continuation", "new_turn", "none"]);
export const ProjectKind = z.enum(PROJECT_KINDS);
export const ProjectRepoSource = z.enum(PROJECT_REPO_SOURCES);
export const ProjectRepoKind = z.enum(PROJECT_REPO_KINDS);
export const ProjectRepoProbe = z.enum(PROJECT_REPO_PROBES);
export const ProjectRole = z.enum(PROJECT_ROLES);
export const ForgeId = z.enum(FORGE_IDS);
export const ProviderId = z.enum(PROVIDER_IDS);
export const ASSIGNMENT_RESULT_STATUSES = ["done", "failed", "stopped", "budget", "lost"] as const;
export const AssignmentResultStatus = z.enum(ASSIGNMENT_RESULT_STATUSES);
export type AssignmentResultStatus = z.infer<typeof AssignmentResultStatus>;

/** The tracker a project reads issues from (`projects.update` `tracker`). */
export const TrackerPin = z.object({
  provider: ProviderId,
  host: str.min(1).optional().meta({ description: "The host of the tracker; left out: the host of the remote of the repo" }),
  project: str.min(1).meta({ description: "The key of the project or repo on the provider (`owner/name` on GitHub)" }),
});
export const IssueState = z.enum(ISSUE_STATES);
export const IssueCloseReason = z.enum(ISSUE_CLOSE_REASONS);
export const IssueActorKind = z.enum(ISSUE_ACTOR_KINDS);
export const IssueEventKind = z.enum(ISSUE_EVENT_KINDS);
export const IssueLinkRole = z.enum(ISSUE_LINK_ROLES);
export const FeedbackTrust = z.enum(["verified", "claimed"]);
export const Rating = z.union([z.literal(1), z.literal(2), z.literal(3)]);
export const SearchMode = z.enum(["hybrid", "semantic", "keyword", "grep", "glob"]);
export const ContextReferenceKind = z.enum(["skill", "prompt", "file", "folder", "attachment", "image", "issue"]);
export const ContextReference = z.strictObject({
  kind: ContextReferenceKind,
  id: z.string().min(1),
  label: z.string().optional(),
});
export const HistorySource = z.enum(["turn_edges", "turn_summaries", "file_units"]);
export const ReadScope = z.enum(["turn_edges", "turn_summaries", "turn_full", "file_units"]);
export const TimelineScope = z.enum(["active", "all"]);
export const TraceNodeKind = z.enum([
  "session", "turn", "model_request", "model_response", "model_retry", "model_failure", "cache_miss",
  "tool_call", "tool_result", "tool_repair", "approval", "escalated_approval", "ask", "permission",
  "hook", "graph_route", "budget_check", "suspension", "control",
  "job", "summary", "memory_recalled", "memory_extracted", "operation", "operation_attempt", "separator", "skill",
]);
export const CauseCategory = z.enum(CAUSE_CATEGORIES);
export const CauseCode = z.enum(CAUSE_CODES);
export const CallErrorKind = z.enum(CALL_ERROR_KINDS);


export const Caller = z.object({ id: Id, name: nstr, kind: CallerKind });

export const Session = z.object({
  id: Id,
  agent_ref: str,
  session_type: str,
  owner_id: Id,
  tenant: str,
  active_timeline_id: Id.nullable(),
  title: nstr,
  title_run_id: nstr.meta({ description: "The run (`sessions.operations.get`) that set the title: a model's, or a person's rename recorded as a run; null while untitled" }),
  state: SessionState,
  forked_from_session_id: Id.nullable(),
  forked_from_turn_id: Id.nullable(),
  trigger: str,
  source: nstr,
  parent_session_id: Id.nullable(),
  parent_turn_id: Id.nullable(),
  parent_call_id: nstr,
  idempotency_key: nstr,
  labels: StringMap,
  team_ref: nstr,
  created_at: ts,
  updated_at: ts,
});

export const SessionListItem = Session.extend({
  last_user_request_at: nts.meta({ description: "When the person last sent a message request to this session: the newest persisted user-only message request, leaving out job results, delegate messages and automated input; null when there is none or the session is not top-level" }),
});

export const SubAgentSession = Session.extend({
  execution: SubAgentExecution.optional(),
  turn_state: TurnState.nullable().meta({ description: "The state of its latest turn on its active timeline; null before it has one" }),
  model: nstr.optional().meta({ description: "The latest model used by the child, or its configured model before it runs" }),
  turn_count: Count,
  total_tokens: Count,
  cost_usd: Money.nullable().meta({ description: "Null when no turn of it was priced" }),
  started_at: nts,
  ended_at: nts,
  child_count: Count.meta({ description: "How many sessions it started itself" }),
  pending_approvals: Count.meta({ description: "How many approvals it holds that wait for a person" }),
});

export const SubagentSession = SubAgentSession.extend({
  task: z.string().meta({ description: "The first non-empty line of the assignment, cut to a few hundred characters" }),
  parent_title: nstr.meta({ description: "The title of the chat that started it; null when that chat has none" }),
  agent_state: z.enum(Object.values(AssignmentState) as [AssignmentState, ...AssignmentState[]]).meta({ description: "How its work stands for the caller (docs/AGENT_SESSIONS.md, \"Agent states\"): working, blocked, done, idle or unknown" }),
  agent_state_cause: z.enum(Object.values(AssignmentStateCause) as [AssignmentStateCause, ...AssignmentStateCause[]]).nullable().meta({ description: "Why `agent_state` is unknown; null for every other state" }),
  viewed_at: nts.meta({ description: "When the caller last opened it (`sessions.mark_seen`); null when never" }),
});

/** Legacy list-result schema alias; SubAgentSession keeps the children endpoint shape. */
export const DelegateSession = SubagentSession;
export type SubagentSession = z.infer<typeof SubagentSession>;

export const SessionAttention = z.object({
  session_id: Id,
  tier: z.enum(Object.values(AttentionTier) as [AttentionTier, ...AttentionTier[]]).meta({ description: "How much it asks for attention (docs/AGENT_SESSIONS.md, \"Attention tiers\"): needs_input, recently_done, working, stale or idle" }),
  stamped_at: Timestamp.meta({ description: "When the host last wrote this tier; not rewritten for an unchanged tier within 10 seconds" }),
  last_activity_at: Timestamp.meta({ description: "The newest sign of life of the session" }),
  restored: z.boolean().meta({ description: "True until a live event confirmed the row after the host started" }),
});

export const SessionActivityItem = z.object({
  session_id: Id,
  project_id: Id.nullable().meta({ description: "The project the session is bound to, or else that of its nearest bound ancestor" }),
  activity: z.enum(Object.values(SessionActivity) as [SessionActivity, ...SessionActivity[]]).meta({ description: "turn: the session's own turn is pending, running or awaiting a tool; background: only a job, a process or a descendant session is working" }),
});

export const TimelineView = z.object({
  id: Id,
  session_id: Id,
  parent_timeline_id: Id.nullable(),
  branched_from_turn_id: Id.nullable(),
  branch_reason: BranchReason,
  created_by: nstr,
  created_at: ts,
});

export const Turn = z.object({
  id: Id,
  session_id: Id,
  origin_timeline_id: Id,
  depth: int,
  parent_turn_id: Id.nullable(),
  origin_turn_id: Id.nullable(),
  continues_turn_id: Id.nullable(),
  trigger: z.enum(TURN_TRIGGERS).nullable().meta({ description: "What started the turn when it was not a person's message: `job_result` (an assignment result delivered into the conversation), `restart_continuation` (the turn that continues one a restart cut short); null for a person's" }),
  job_id: nstr.meta({ description: "The job whose result started the turn (the first one when several results were batched into it); null unless `trigger` is set" }),
  agent_revision: nstr,
  external_ref: nstr,
  state: TurnState,
  last_applied_seq: Count.optional().meta({ description: "The `seq` of the newest event of the turn stored in its messages and tool calls, in the numbering of `turns.follow`. A lower bound: it does not count streamed deltas, so a follow resumed from it can repeat or lose text" }),
  suspended_at: nts,
  suspension: OpenMap,
  deadline_at: nts,
  input_tokens: Count,
  output_tokens: Count,
  cache_read_tokens: Count,
  cache_write_tokens: Count,
  steps_count: Count,
  tool_calls_count: Count,
  duration_ms: Count,
  waited_ms: Count,
  cost_usd: Money.nullable(),
  unpriced_messages: Count,
  started_at: nts,
  ended_at: nts,
  last_event_at: nts,
  cancel_requested_at: nts,
  cancel_reason: nstr,
  cancelling: z.boolean(),
  metadata: StringMap,
  cause_category: CauseCategory.nullable(),
  cause_code: CauseCode.nullable(),
  cause_message: nstr,
  cause_detail: OpenMap.nullable(),
  error_code: nstr,
  error_message: nstr,
  model: nstr,
  harness: nstr,
});


const FileSource = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("uri"), uri: str }),
  z.object({ kind: z.literal("bytes"), data: str.meta({ description: "base64" }) }),
  z.object({ kind: z.literal("provider_file"), provider: str, file_id: str }),
  z.object({ kind: z.literal("stored_file"), file_id: Id, sha256: str }),
]);

const TextSource = z.object({ kind: z.enum(TEXT_SOURCE_KINDS), name: str });

export const AiMessagePart = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("text"), text: str, source: TextSource.optional() }),
  z.object({ kind: z.literal("reasoning"), text: str, signature: nstr.optional(), redacted_data: nstr.optional() }),
  z.object({ kind: z.literal("tool_use"), tool_use_id: str, name: str, input: OpenMap }),
  z.object({ kind: z.literal("tool_result"), tool_use_id: str, output: str, is_error: z.boolean(), launches: z.array(z.object({ index: int.min(0), job_id: str, session_id: str, tool: str })).optional(), output_bytes: int.min(0).optional().meta({ description: "Set only when `output` was clipped (a lean transcript read): the size of the whole output in bytes. turns.get has it whole." }) }),
  z.object({ kind: z.literal("file"), media_type: str, name: nstr.optional(), source: FileSource }),
]);

export const AiMessage = z.object({
  id: Id.nullable().optional(),
  role: z.enum(["system", "user", "assistant", "tool"]),
  content: z.array(AiMessagePart).min(1),
  caller: Caller.nullable().optional(),
  references: z.array(ContextReference).optional(),
});

export const MessageInput = z.union([str.min(1), AiMessage]);

export const Message = z.object({ id: Id, turn_id: Id, sequence: Count, message: AiMessage, created_at: ts });

export const ToolCall = z.object({
  turn_id: Id,
  call_id: str,
  tool_use_id: str,
  state: ToolCallState,
  deadline: nts,
  call: z.object({
    call_id: str,
    tool_use_id: str,
    step: int,
    name: str,
    input: OpenMap,
    state: ToolCallState,
    attempt: int,
    source_message_id: Id,
    source_content_index: int,
    result_message_id: Id.nullable(),
    decided_by: nstr,
    deadline: nts,
    dispatched_at: nts,
    resolved_at: nts,
    error: OpenMap.nullable(),
    result: OpenMap.nullable(),
  }),
  repair_of: nstr,
});

const SeparatorChange = z.object({ from: nstr, to: nstr });

export const TurnSeparator = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("settings_changed"), model: SeparatorChange.nullable(), reasoning: SeparatorChange.nullable(), harness: SeparatorChange.nullable() }),
  z.object({ kind: z.literal("day_gap"), from_day: str, to_day: str, days: int.min(1) }),
  z.object({ kind: z.literal("branched"), session_id: Id, timeline_id: Id, message_id: Id }),
  z.object({ kind: z.literal("folder_added"), path: str, branch: nstr }),
  z.object({ kind: z.literal("branch_changed"), path: str, from: nstr, to: nstr }),
  z.object({ kind: z.literal("compaction_failed"), code: str, message: str, before_message_id: Id.nullable().meta({ description: "The compaction failed just before this message; null when nothing was sent after it." }), before_sequence: Count.optional().meta({ description: "The sequence of that message, in a partial read only" }) }),
  z.object({
    kind: z.literal("compacted"),
    summary_id: Id.nullable(),
    summary_message_id: Id.nullable(),
    revision: int.min(1).nullable(),
    turns_covered: Count,
    tokens_before: Count.nullable().optional(),
    tokens_after: Count.nullable().optional(),
    trigger: z.enum(["tokens", "manual"]),
    placement: z.enum(["before", "during", "after"]),
    before_sequence: Count.optional().meta({ description: "The sequence of the message the line goes before, in a partial read only" }),
  }),
]);

export const TranscriptTurn = z.object({ turn: Turn, messages: z.array(Message), tool_calls: z.array(ToolCall), separators: z.array(TurnSeparator), older_before_sequence: Count.nullable().optional().meta({ description: "With sessions.transcript `tail`: read older messages with turns.messages.list before this sequence; null when none is left" }) });

/** Host-authored queue updates; null for anything a person or client wrote. */
export const RequestOrigin = z.object({
  kind: z.enum(REQUEST_ORIGIN_KINDS),
  outcome: AssignmentResultStatus.nullable(),
  job_id: nstr,
  session_id: nstr,
  tool: nstr,
});

export const Request = z.object({
  id: Id,
  session_id: Id,
  seq: int,
  content: AiMessage,
  author_id: Id,
  author_kind: CallerKind,
  kind: RequestKind,
  disposition: RequestDisposition,
  state: RequestState,
  options: OpenMap,
  reason: nstr,
  idempotency_key: nstr,
  timeline_id: Id.nullable(),
  applied_to_turn_id: Id.nullable(),
  coalesced_into_id: Id.nullable(),
  expires_at: nts,
  created_at: ts,
  applied_at: nts,
  origin: RequestOrigin.nullable().default(null),
});

export const QueueLease = z.object({ holder: str, holder_is_me: z.boolean(), expires_at: ts });

export const QueueDeliveryState = z.enum(["reserved", "awaiting", "accepted", "uncertain", "invalid"]);
export const QueueDeliveryCause = z.enum(["crash", "ambiguous_write", "deadline", "terminal_exit"]);
export const QueueDelivery = z.object({
  state: QueueDeliveryState,
  attempt_id: Id.nullable(),
  cause: QueueDeliveryCause.nullable(),
});

export const QueueItem = Request.extend({
  position: int,
  edited_at: nts,
  promoted_at: nts,
  lease: QueueLease.nullable(),
  delivery: QueueDelivery.nullable().default(null),
});

export const WaitingOn = z.object({ turn_id: Id.nullable(), state: TurnState.nullable(), since: nts, queue_depth: Count });


export const FileView = z.object({
  id: Id,
  session_id: Id,
  message_id: Id.nullable(),
  name: str,
  media_type: str,
  bytes: Count,
  sha256: str,
  created_by: str,
  created_at: ts,
  ingest_state: FileIngestState,
  ingest_attempts: Count,
  ingest_error: nstr,
  ingested_at: nts,
  extractor: nstr,
  extractor_version: nstr,
  unit_count: Count,
});

export const FileUnit = z.object({ unit_index: Count, kind: FileUnitKind, label: str, text: str, truncated: z.boolean() });


export const Fact = z.object({
  id: Id,
  session_id: Id,
  timeline_id: Id,
  source_turn_id: Id,
  kind: str,
  statement: str,
  agent_ref: str,
  session_type: str,
  owner_id: Id,
  team_ref: nstr,
  superseded_by: Id.nullable(),
  created_at: nts,
  origin: MemoryOrigin,
  created_by: nstr,
  cluster_id: Id.nullable(),
  tags: z.array(str),
  external_key: nstr,
  embedding_model: nstr,
});

export const MemoryLabel = z.object({
  id: Id,
  name: str,
  purpose: MemoryLabelPurpose,
  system: z.boolean(),
  description: str,
  origin: MemoryLabelOrigin,
  usage: Count,
  created_by: nstr,
  created_at: nts,
});

export const Tombstone = z.object({
  id: Id,
  agent_ref: str,
  visibility: MemoryVisibility,
  owner_id: Id.nullable(),
  team_ref: nstr,
  created_by: nstr,
  created_at: nts,
});


export const PendingApproval = z.object({
  id: Id,
  ask_id: str,
  root_session_id: Id,
  raised_session_id: Id,
  raised_turn_id: Id,
  path: z.array(Id),
  tool: str,
  input: OpenMap,
  title: str,
  description: str,
  created_at: ts,
  expires_at: nts,
});

export const Reply = z.object({ question_id: str, chosen: z.array(str), custom: nstr.optional() });

export const Answer = z.object({
  ask_id: str,
  by: nstr,
  at: ts,
  outcome: AnswerOutcome,
  approved: z.boolean().nullable(),
  reason: str,
  duration: AnswerDuration.nullable(),
  replies: z.array(Reply),
});

export const Ask = PendingApproval.extend({
  state: z.enum(["pending", "answered", "expired", "canceled"]),
  answer: Answer.nullable(),
  answered_by: nstr,
  answered_at: nts,
});


export const Project = z.object({
  id: Id,
  tenant: str,
  owner_id: nstr,
  name: str,
  slug: str.meta({ description: "The project's folder name under the projects base; unique per tenant, kept when the project is renamed" }),
  kind: ProjectKind,
  root_path: str.meta({ description: "The project's folder: `<base>/<slug>`" }),
  created_at: ts,
  updated_at: ts.meta({ description: "The compare-and-set token of a write (`expected_updated_at`)" }),
});

export const ProjectRepoRemote = z.object({
  name: str,
  url: str,
  host: nstr,
  owner: nstr,
  repo: nstr,
  forge: ForgeId.nullable(),
});

export const ProjectRepoDetected = z.object({
  git_root: str,
  branch: nstr,
  default_branch: nstr,
  remotes: z.array(ProjectRepoRemote),
  probe: ProjectRepoProbe.optional().meta({ description: "`git`: the git executable answered. `marker`: it could not, so the branch and remotes were read from the `.git` files (absent on a repo recorded before this: read as `git`)" }),
  warning: str.optional().meta({ description: "Why git could not answer, when `probe` is `marker`; redetect upgrades the record once git answers" }),
});

export const ProjectRepoInspection = z.strictObject({
  path: str.meta({ description: "The canonical requested folder path; git_root does not widen access" }),
  kind: ProjectRepoKind,
  name: str,
  git_root: str.nullable(),
  branch: str.nullable(),
  already_linked: z.boolean(),
});

export const ProjectRepo = z.object({
  project_id: Id,
  id: Id,
  name: str.meta({ description: "Unique inside the project" }),
  path: str,
  source: ProjectRepoSource,
  kind: ProjectRepoKind,
  position: int,
  detected: ProjectRepoDetected.nullable().meta({ description: "null for a plain folder" }),
  created_at: ts,
});

export const ProjectPerson = z.object({
  project_id: Id,
  person: str.meta({ description: "The person's id" }),
  role: ProjectRole,
});

export const ProjectSummary = z.object({
  project_id: Id,
  repos: z.array(z.object({ name: str, path: str, kind: ProjectRepoKind })).meta({ description: "The project's repos, in order" }),
  session_count: Count.meta({ description: "The top-level chats bound to the project; a sub-agent's session is not counted" }),
  open_session_count: Count.meta({ description: "Of those, the ones that are not closed" }),
  last_active_at: nts.meta({ description: "The latest update of those chats; null with none" }),
});

export const SharedFolder = z.object({
  path: str.meta({ description: "The folder, as the first project that holds it spells it" }),
  projects: z.array(z.object({ id: Id, name: str })).meta({ description: "The projects that hold it (two or more), in the order of `projects.list`" }),
});

export const ProjectContextSummary = z.object({
  context_files: z.array(str).meta({ description: "Project instruction files found in the scanned folders (such as AGENTS.md, CLAUDE.md)" }),
  skills: z.array(str).meta({ description: "Skills discovered from the scanned folders (sorted by name)" }),
});

export const ProjectDetail = Project.extend({
  repos: z.array(ProjectRepo),
  tracker: TrackerPin.nullable().optional().meta({ description: "The issue tracker pinned for the project; null or absent: the remote of the repo is used" }),
  project_context: ProjectContextSummary.optional().meta({ description: "Project instruction files and skills scanned from the project's folders" }),
});


export const IssueActor = z.object({ kind: IssueActorKind, ref: str.min(1).meta({ description: "A caller id for a person; an agent name or session id for an agent" }) });

export const IssueLink = z.object({
  role: IssueLinkRole,
  session_id: Id,
  turn_id: Id,
  job_id: nstr,
  agent_ref: nstr,
  created_at: ts,
});

export const Milestone = z.object({
  id: Id,
  project_id: Id,
  title: str,
  state: z.enum(MilestoneState),
  created_at: ts,
  updated_at: ts,
});

export const MilestoneView = Milestone.extend({ total: int, completed: int });

export const Issue = z.object({
  id: Id,
  tenant: str,
  project_id: Id,
  session_id: nstr,
  parent_id: nstr,
  milestone_id: Id.nullable().optional(),
  number: int.meta({ description: "Per project" }),
  title: str,
  body: str,
  state: IssueState,
  close_reason: IssueCloseReason.nullable().meta({ description: "Set exactly when the state is `closed`" }),
  assignee_kind: IssueActorKind.nullable(),
  assignee_ref: nstr,
  created_by_kind: IssueActorKind,
  created_by_ref: str,
  external_ref: nstr,
  position: z.number(),
  labels: z.array(str).meta({ description: "Sorted" }),
  links: z.array(IssueLink).meta({ description: "Oldest first; an old issue has none" }),
  created_at: ts,
  updated_at: ts.meta({ description: "The compare-and-set token of a write (`expected_updated_at`)" }),
  closed_at: nts,
});

export const IssueEvent = z.object({
  id: Id,
  issue_id: Id,
  seq: int,
  kind: IssueEventKind,
  actor_kind: IssueActorKind,
  actor_ref: str,
  data: OpenMap.nullable(),
  created_at: ts,
});

export const Terminal = z.object({
  id: Id,
  title: str,
  cwd: str.meta({ description: "The absolute working folder the shell started in" }),
  cwd_source: z.enum(TERMINAL_CWD_SOURCES),
  shell: str.meta({ description: "The id of the shell (`terminals.shells`)" }),
  pid: int.nullable().meta({ description: "The shell process; null when it is not known (a fake driver) or has ended" }),
  status: z.enum(TERMINAL_STATUSES),
  exit_code: int.nullable().meta({ description: "Set when `status` is `exited`" }),
  cols: int,
  rows: int,
  head: int.meta({ description: "The offset after the newest output" }),
  session_id: nstr.optional().meta({ description: "The chat the terminal was opened for, when there is one" }),
  project_id: nstr.optional(),
  opener: z.enum(TERMINAL_OPENERS).meta({ description: "Who opened it: the user, or the agent (`terminal_open`)" }),
  owner_session_id: nstr.optional().meta({ description: "For an agent-opened terminal, the chat of the agent that owns it" }),
  shared: z.boolean().meta({ description: "A terminal of the user that the agent may read and type into (`terminals.update`); an agent-opened terminal is the agent's own" }),
  created_at: ts.optional(),
});

export const TerminalShell = z.object({
  id: str,
  kind: z.enum(TERMINAL_SHELL_KINDS),
  label: str,
  executable: str,
  args: z.array(str).optional(),
});

export const WorkspaceRepo = z.object({
  name: str.meta({ description: "The repo's name in the project (the folder inside the task folder)" }),
  kind: ProjectRepoKind,
  path: str,
  worktree: z.boolean().optional().meta({ description: "Whether the folder is an actual Git worktree" }),
  branch: nstr.meta({ description: "The branch the worktree has checked out; null for a folder repo" }),
  dirty: z.boolean().meta({ description: "The worktree has uncommitted files" }),
  unmerged: z.boolean().meta({ description: "The worktree has commits that no default branch or remote has" }),
});

export const Workspace = z.object({
  name: str,
  path: str,
  repos: z.array(WorkspaceRepo),
  dirty: z.boolean(),
  unmerged: z.boolean(),
  sessions: z.array(Id).meta({ description: "The sessions bound to this folder that are not closed" }),
  phase: z.enum(TASK_FOLDER_PHASES).meta({ description: "The life phase: creating, ready, rolling_back, removing, or missing (a session is bound but the folder or its repos are gone)" }),
});

export const WorkspaceStatusRepo = z.object({
  name: str.meta({ description: "The repo's name in the project" }),
  branch: nstr,
  head_id: nstr.meta({ description: "The commit id of HEAD" }),
  dirty_count: Count.meta({ description: "Entries of `git status`, untracked files included" }),
  ahead: Count.nullable().meta({ description: "Commits on HEAD that the base lacks" }),
  behind: Count.nullable().meta({ description: "Commits on the base that HEAD lacks" }),
  base: nstr.meta({ description: "The branch recorded as the base when the worktree was made" }),
});

export const WorkspaceStatus = z.object({
  name: str,
  phase: z.enum(TASK_FOLDER_PHASES),
  freshness: z.enum(STATUS_FRESHNESSES),
  repos: z.array(WorkspaceStatusRepo),
});

export const WorkspaceCreatedRepo = z.object({
  name: str,
  kind: ProjectRepoKind,
  path: str,
  branch: nstr,
  mode: z.enum(["worktree", "linked", "marker", "skipped"]),
  created: z.boolean().meta({ description: "false when it existed already (create makes only what is missing)" }),
  base: nstr.meta({ description: "The ref the new branch started from; null for a link, for a branch that existed, and for a worktree that existed" }),
  setup: z
    .object({
      state: z.enum(["none", "approved", "needs_approval", "refused"]).meta({ description: "none: no setup command asked for, or the worktree existed. approved: its hash is approved, so the app may run it in a terminal pane. needs_approval: not approved yet (see projects.workspaces.setup_approve). refused: empty command, or this host cannot store approvals" }),
      command: nstr.meta({ description: "The trimmed setup command; null for none" }),
      hash: nstr.meta({ description: "The sha256 hex of the trimmed command; null for none and refused" }),
    })
    .meta({ description: "The setup command of the new worktree. The backend never runs it" }),
  warnings: z.array(str).meta({ description: "What the .worktreeinclude copy and the shared directory links could not do (a refused line, a missing folder, a failed link). They never fail the create" }),
});

export const WorkspaceCreated = z.object({ name: str, path: str, repos: z.array(WorkspaceCreatedRepo) });

export const LineageRef = z.object({ kind: z.enum(LINEAGE_KINDS), id: str });

export const WorkspaceLineage = z.object({
  id: Id,
  project_id: Id,
  parent: LineageRef,
  child: LineageRef,
  origin: z.enum(LINEAGE_ORIGINS),
  created_by: str,
  created_at: ts,
  checkouts: z.array(z.object({
    repo: str,
    path: str,
    branch: nstr,
    branch_created: z.boolean(),
  })).nullable().optional().meta({ description: "Git worktrees created by this operation and whether each branch was newly created; null for an older record" }),
});


export const Job = z.object({
  id: Id,
  session_id: Id,
  turn_id: Id,
  call_id: str,
  tool: str,
  state: JobState,
  caller_id: nstr,
  output: z.unknown().nullable(),
  error: z.unknown().nullable(),
  child_session_id: Id.nullable(),
  started_at: ts,
  finished_at: nts,
  delivered_at: nts,
  delivery: JobDelivery.nullable(),
  delivered_turn_id: Id.nullable(),
});

export const Feedback = z.object({
  turn_id: Id,
  message_id: Id.nullable().optional(),
  reviewed_by: str,
  rating: Rating,
  trust: FeedbackTrust,
  surface: str,
  comment: nstr,
  preferred_response: nstr.optional(),
  score: z.number().int().min(0).max(100).nullable().optional(),
  flagged: z.boolean().optional(),
  created_at: nts,
  updated_at: nts,
});

export const Tally = z.object({ "1": Count, "2": Count, "3": Count });

export const Summary = z.object({
  id: Id,
  session_id: Id,
  timeline_id: Id,
  through_turn_id: Id,
  revision: int,
  trigger: z.enum(["tokens", "manual"]),
  content: str,
  produced_by: str,
  token_count: Count,
  replaced_token_count: Count,
  turns_covered: Count,
  created_at: nts,
});

export const UsageRow = z.object({
  key: nstr,
  sessions: Count,
  turns: Count,
  input_tokens: Count,
  output_tokens: Count,
  cost_usd: Money.nullable(),
  unpriced_turns: Count,
});

export const SessionUsage = z.object({
  turns: Count,
  tokens: Count,
  input_tokens: Count,
  output_tokens: Count,
  cache_read_tokens: Count,
  cache_write_tokens: Count,
  cost_usd: Money.nullable(),
  unpriced_turns: Count,
});

const ContextShare = z.object({ tokens: Count });

const ContextServerShare = z.object({ server: nstr, tools: Count, tokens: Count, cost_usd: Money.nullable() });

export const CONTEXT_KINDS = ["system", "skill", "instructions", "memory", "tool_definition", "user", "assistant", "tool_call", "tool_result", "file"] as const;

export const ContextComponent = z.object({
  kind: z.enum(CONTEXT_KINDS),
  name: nstr,
  tokens: Count,
  estimated_tokens: Count,
  cost_usd: Money.nullable(),
});

export const SessionWorkspace = z.object({
  path: nstr,
  exists: z.boolean(),
  project_context: ProjectContextSummary.optional().meta({ description: "Project instruction files and skills scanned from the session's working and granted folders" }),
});

export const SessionProject = z.object({ project: Project.nullable(), workspace: nstr, writer: nstr });

export const SessionContext = z.object({
  runtime: z.object({
    status: z.enum(["reported", "pending"]), reasoning: nstr,
    previous: z.object({ used: Count, window: Count.nullable() }).optional(),
  }).optional(),
  timeline_id: Id,
  source: z.enum(["last_request", "transcript"]),
  turn_id: Id.nullable(),
  message_id: Id.nullable(),
  model: nstr,
  total_tokens: Count,
  reported: z.boolean(),
  estimated_tokens: Count,
  output_tokens: Count.nullable(),
  input_cost_usd: Money.nullable(),
  output_cost_usd: Money.nullable(),
  window_tokens: Count.nullable().default(null).meta({ description: "The context window the running harness reported with the last request; null when it reported none or the measurement is stale" }),
  compaction_trigger: Count.nullable().default(null).meta({ description: "The input size in tokens over which the next model call is compacted; null when compaction is off, another harness owns the context, or the model's limits are not known" }),
  route: nstr.default(null).meta({ description: "The model address the last request ran on; a runtime window applies only while it matches the session's selected model" }),
  harness_session_id: nstr.default(null).meta({ description: "The harness's own session or thread id that served the last request" }),
  components: z.array(ContextComponent),
  not_recorded: z.array(z.enum(CONTEXT_KINDS)),
  by_kind: z.object({
    system: ContextShare,
    user: ContextShare,
    assistant: ContextShare,
    tool_call: ContextShare,
    tool_result: ContextShare,
    tool_definitions: ContextShare,
  }),
  by_server: z.array(ContextServerShare).meta({ description: "The tool definitions added up per MCP server (the id before `___`), largest first; the tools of no server are one row with a null `server`" }),
});

export const UsageCategoryName = z.enum(Object.values(UsageCategory) as [UsageCategory, ...UsageCategory[]]);
export const UsagePartName = z.enum(Object.values(UsagePart) as [UsagePart, ...UsagePart[]]);

const usageLine = {
  calls: Count,
  unpriced_calls: Count,
  input_tokens: Count,
  output_tokens: Count,
  cache_read_tokens: Count,
  cache_write_tokens: Count,
  cost_usd: Money.meta({ description: "The sum of the priced calls" }),
};

export const UsageCategoryLine = z.object({
  category: UsageCategoryName,
  ...usageLine,
  parts: z.array(z.object({ part: UsagePartName, ...usageLine })).meta({ description: "The cases of context preparation, or what was embedded; empty for the other categories" }),
});

export const TurnCall = z.object({
  message_id: Id,
  purpose: str,
  category: UsageCategoryName.optional().meta({ description: "Where the spend came from, derived from the purpose" }),
  part: UsagePartName.nullable().optional().meta({ description: "The case of context preparation, or what was embedded; null for any other call" }),
  step: int,
  model: str,
  provider: nstr,
  node: nstr,
  input_tokens: Count,
  output_tokens: Count,
  cache_read_tokens: Count,
  cache_write_tokens: Count,
  cost_usd: Money.nullable(),
  priced: z.boolean(),
  at: ts,
  context: z
    .object({
      reported: z.boolean(),
      request_tokens: Count,
      estimated_tokens: Count,
      input_cost_usd: Money.nullable(),
      output_cost_usd: Money.nullable(),
      components: z.array(ContextComponent),
    })
    .nullable(),
  aspect: nstr.optional().meta({ description: "The aspect of the operation that made the call; null for the turn's own calls" }),
  operation: nstr.optional().meta({ description: "The operation id (the call's purpose); null for the turn's own calls" }),
  run_id: nstr.optional().meta({ description: "The run the call belongs to; null for the turn's own calls" }),
  attempt: int.nullable().optional().meta({ description: "The attempt's place in the run's executor chain, from 1; null for the turn's own calls" }),
});

export const InspectCall = z.object({
  tool_name: str,
  started_at: nts,
  ended_at: nts,
  outcome: z.enum(["ok", "error", "no_result"]),
  argument_bytes: Count,
});

export const InspectStep = z.object({
  step: int,
  message_id: Id,
  purpose: str,
  at: ts,
  model: str,
  provider: nstr,
  stop_reason: nstr,
  latency_ms: int.nullable(),
  input_tokens: Count,
  cache_read_tokens: Count,
  cache_write_tokens: Count,
  output_tokens: Count,
  cost_usd: Money.nullable(),
  components: z.array(ContextComponent),
  prompt_digest: nstr.meta({ description: "The digest of the prompt snapshot of this call (sessions.prompt_snapshot.get); null for a call made before snapshots were recorded" }),
  calls: z.array(InspectCall).meta({ description: "The tool calls this step's answer made, read from the stored messages" }),
});

export const InspectOtherCall = z.object({
  message_id: Id,
  purpose: str,
  category: UsageCategoryName,
  part: UsagePartName.nullable(),
  kind: z.enum(Object.values(UsageCallKind) as [UsageCallKind, ...UsageCallKind[]]).meta({ description: "The kind of model call: the endpoint it went to" }),
  model: str,
  provider: nstr,
  calls: Count,
  unpriced_calls: Count,
  input_tokens: Count,
  cache_read_tokens: Count,
  cache_write_tokens: Count,
  output_tokens: Count,
  cost_usd: Money.nullable().meta({ description: "The sum of the priced calls; null when none has a price" }),
  at: ts,
  latency_ms: int.nullable(),
});

export const InspectTurn = z.object({
  id: Id,
  state: str,
  model: nstr,
  started_at: nts,
  ended_at: nts,
  duration_ms: Count,
  tokens: Count,
  cost_usd: Money.nullable(),
  total_cost_usd: Money.meta({ description: "Every priced call of the turn, as turns.calls gives it" }),
  unpriced_calls: Count,
  breakdown: z.array(UsageCategoryLine),
  steps: z.array(InspectStep).meta({ description: "The turn's own model calls" }),
  other_calls: z.array(InspectOtherCall).meta({ description: "The calls the turn caused beside its steps; the embeddings of one source and model are one row" }),
});

export const SessionInspect = z.object({
  session: z.object({ id: Id, title: nstr, agent: str, session_type: str, created_at: nts, model: nstr }),
  timeline_id: Id,
  turns: z.array(InspectTurn),
  totals: z.object({
    by_model: z.array(
      z.object({
        model: str,
        steps: Count,
        input_tokens: Count,
        cache_read_tokens: Count,
        cache_write_tokens: Count,
        output_tokens: Count,
        cost_usd: Money,
        unpriced_steps: Count,
      }),
    ),
    by_tool: z.array(z.object({ tool_name: str, calls: Count, errors: Count, argument_bytes: Count })),
  }),
});

export const PromptSnapshot = z.object({
  digest: str,
  system_parts: z.array(z.object({ kind: str, name: str, text: str })),
  tools: z.array(z.object({ name: str, description: nstr, parameters: z.unknown() })),
  created_at: nts,
});


export const HistoryHit = z.object({
  kind: z.enum(["edge", "turn_summary", "file_unit"]),
  session_id: Id,
  turn_id: Id.nullable(),
  position: int.nullable(),
  edge: z.enum(["first", "last"]).nullable(),
  file_id: Id.nullable(),
  unit_index: int.nullable(),
  file_name: nstr,
  unit_label: nstr,
  path: str,
  snippet: str,
  relevance: z.number().min(0).max(1),
  semantic: z.boolean(),
});

export const MemoryHit = z.object({
  memory: Fact,
  score: z.number().nullable(),
  relevance: z.number().nullable(),
  similarity: z.number().nullable(),
  sources: z.array(Id),
  member_ids: z.array(Id),
});


export const Pricing = z.object({
  prompt: Money.optional(),
  completion: Money.optional(),
  input_cache_read: Money.optional(),
  input_cache_write: Money.optional(),
  input_cache_write_1h: Money.optional(),
  internal_reasoning: Money.optional(),
  image_token: Money.optional(),
  audio: Money.optional(),
  audio_output: Money.optional(),
  input_audio_cache: Money.optional(),
  request: Money.optional(),
  image: Money.optional(),
  image_output: Money.optional(),
  web_search: Money.optional(),
  overrides: z.array(OpenMap),
  discount: z.number().min(0).max(1).nullable().optional(),
});

const ModelMetadataLimit = z.object({
  value: Count.positive().max(Number.MAX_SAFE_INTEGER),
  source: z.object({
    url: str.url(),
    field: str.min(1),
    provider_id: str,
    model_id: str,
    retrieved_at: IsoInstant,
    scope: z.enum(["model", "top_route"]),
  }),
});

export const ModelOffering = z.object({
  address: str,
  key: nstr,
  provider_id: str,
  model_id: str,
  name: nstr,
  lab: z.object({ id: str, name: str }).nullable(),
  lab_model: z
    .object({
      id: str,
      name: str,
      description: nstr.optional(),
      expires_on: DateOnly.nullable().optional(),
      knowledge_cutoff: nstr.optional(),
      tokenizer: nstr.optional(),
      instruct_type: nstr.optional(),
      is_moderated: z.boolean().nullable().optional(),
    })
    .nullable(),
  capabilities: OpenMap,
  max_prompt_tokens: Count.positive().nullable().optional(),
  sources: StringMap.optional(),
  resolution_error: nstr.optional(),
  metadata_refresh: z.object({
    phase: z.enum(["idle", "refreshing", "ready", "failed", "cancelled"]),
    request_id: Count,
    next_attempt_at: Count,
    error: str.optional(),
    data: z.array(z.object({
      provider_id: str,
      model_id: str,
      limits: z.object({
        context_tokens: ModelMetadataLimit.optional(),
        max_prompt_tokens: ModelMetadataLimit.optional(),
        max_output_tokens: ModelMetadataLimit.optional(),
      }),
    })),
  }).optional(),
  pricing: Pricing.nullable().optional(),
  discount: z.number().min(0).max(1).nullable(),
  enabled: z.boolean(),
  deprecated: z.boolean(),
  decision: z.enum(["native", "structured", "plain", "none"]).optional(),
});


export const Provenance = z.object({
  kind: str,
  registry: str,
  id: str,
  plugin: nstr.optional(),
  bundle: nstr.optional(),
  version: nstr.optional(),
  swaps: z.unknown().optional(),
  boot: z.unknown().optional(),
});

export const TraceNode = z.object({
  id: str,
  kind: TraceNodeKind,
  parent_id: nstr,
  session_id: Id,
  turn_id: Id.nullable(),
  at: ts,
  ended_at: nts,
  duration_ms: Count.nullable(),
  title: str,
  data: OpenMap,
  provenance: z.array(Provenance),
});


export const SessionType = z.object({ code: str, name: str, description: nstr, active: z.boolean() });

export const SettingsObject = verbatim(OpenMap, "E1: a sparse SessionConfig or AiAgentConfig, keys as its own schema spells them (camelCase)");

export const TypeSettings = z.object({
  session_type: str,
  version: int,
  config: SettingsObject,
  runtime: z.object({ graph: str, harness: nstr.optional() }).nullable(),
  created_at: nts,
  created_by: nstr,
});

export const SessionSettingsLayer = z.object({
  session_id: str,
  version: int,
  config: SettingsObject,
  created_at: nts,
  created_by: nstr,
});

export const SessionSettingsView = z.object({
  session_id: str,
  session_type: str,
  version: int.meta({ description: "0 while the session overrides nothing" }),
  config: SettingsObject,
  type_version: z.number().int().nullable().meta({ description: "The version of the type's layer this session inherits; null when the type has none" }),
  effective: SettingsObject,
  inherited: SettingsObject.meta({ description: "What the session would run with if its own layer set nothing: its type's, else the code's (what a reset gives)" }),
  sources: verbatim(z.record(z.string(), z.enum(["session", "agent", "type", "file", "code"])), "E1: the layer of each dotted setting key, spelled as the schema spells it"),
  can_widen: z.boolean().meta({ description: "Whether the caller may make this session more permissive than its type (an operator)" }),
  created_at: nts,
  created_by: nstr,
});

export const SessionAgentBinding = z.object({
  id: Id,
  session_id: Id,
  agent_id: str.meta({ description: "The catalogue id the binding names: the slug, or `<bundle>:<slug>`" }),
  agent_revision: str.meta({ description: "The content hash of the definition that was bound" }),
  role: z.enum(["primary", "subagent", "delegate"]),
  definition_snapshot: verbatim(OpenMap, "E4: what was bound, keys as the definition file spells them (camelCase), nothing renamed"),
  bound_at: nts,
  bound_by: nstr,
  ended_at: nts,
});


export const EmbeddingDescription = str.meta({ description: "A model address or `none`" });

export const HostDescription = z.object({
  storage: str,
  concurrent_units: z.boolean(),
  embedding: EmbeddingDescription,
  tenant: str,
  files: str.meta({ description: "A store kind or `none`" }),
  extractors: z.enum(["default", "custom", "empty", "none"]),
  seams: StringMap.optional(),
  loops: z.array(str),
});

export const HostReport = z.object({
  seams: z.array(z.object({ key: str, provider: str, required: z.boolean() })),
  missing: z.array(str),
  embedding: z.object({ mode: z.enum(["none", "model"]), model: nstr, dimensions: int.nullable(), judge: nstr }),
  storage: z.object({ kind: str, concurrent_units: z.boolean() }),
  files: z.object({
    kind: str,
    limits: OpenMap,
    ingest: z.object({ extractors: z.unknown(), by_state: OpenMap, failures: z.unknown() }),
    collector_every_seconds: int.nullable(),
  }),
  models: z.object({ count: Count, unpriced: Count }),
  prompts: z.array(z.object({ id: str, source: z.enum(["config", "builtin"]), origin: str, setting_in: nstr })),
  warnings: z.array(str),
});

export const SearchModes = z.array(SearchMode);

export const Features = z.object({
  embedding: EmbeddingDescription,
  files: str,
  extractors: str,
  search_modes: SearchModes,
  trace: z.boolean(),
  feed: z.boolean(),
  terminals: z.boolean().meta({ description: "Whether the host runs terminals (`terminals.enabled`); a client hides the terminal kind when false" }),
  event_types: z.array(str).optional().meta({ description: "The `EventType` values the host publishes; absent on an old host (unknown: a client keeps its poll)" }),
});

export const Explained = z.object({
  key: str,
  value: z.unknown().optional(),
  layer: z.enum(["code", "file", "type", "agent", "session", "call", "unset"]),
  origin: str,
  offered: z.array(z.object({ layer: z.enum(["code", "file", "type", "agent", "session", "call"]), origin: str, value: z.unknown(), applied: z.boolean() })),
});


const JsonSchemaObject = verbatim(z.record(z.string(), z.unknown()), "E5: a JSON Schema document, keys as JSON Schema spells them (additionalProperties, anyOf), nothing renamed");

export const OperationExecutor = z.object({
  endpoint: str.meta({ description: "The kind of endpoint: chat, decision, extraction, embedding, rerank" }),
  model: str.meta({ description: "A model address, or `inherit` for the session's own" }),
  provider: nstr.optional(),
  request: z.record(z.string(), z.unknown()).optional().meta({ description: "The request settings of the call (max_output_tokens, temperature ...)" }),
  min_confidence: z.number().min(0).max(1).nullable().optional(),
  shadow: z.boolean().optional().meta({ description: "Runs and is recorded, never decides" }),
});

export const OperationPromptParameter = z.object({ name: str, required: z.boolean() });

export const OperationCatalogueEntry = z.object({
  id: str.meta({ description: "`<aspect>.<operation>`: also its name in events and its purpose in the usage ledger" }),
  aspect: str,
  operation: str,
  prompt_id: str,
  endpoints: z.array(str).meta({ description: "The endpoint kinds the operation may run on" }),
  implemented_endpoints: z.array(str).meta({ description: "The endpoint kinds a call can run on now" }),
  default_executors: z.array(OperationExecutor).meta({ description: "The chain in force when no layer sets one" }),
  enabled_by_default: z.boolean(),
  inherits_aspect_options: z.boolean(),
  default_settings: OpenMap,
  options_schema: JsonSchemaObject,
  option_defaults: OpenMap,
  prompt_parameters: z.array(OperationPromptParameter),
});

export const OperationAspect = z.object({
  id: str,
  title: str,
  description: str,
  options_schema: JsonSchemaObject.meta({ description: "The aspect-level options" }),
  operations: z.array(OperationCatalogueEntry),
});

export const OperationCatalogue = z.object({
  endpoint_kinds: z.array(str),
  aspects: z.array(OperationAspect),
});

export const OperationUsage = z.object({
  prompt_tokens: Count,
  completion_tokens: Count,
  total_tokens: Count,
  cache_read_tokens: Count.optional(),
  cache_write_tokens: Count.optional(),
  reasoning_tokens: Count.optional(),
});

export const OperationAttempt = z.object({
  run_id: Id,
  n: int,
  endpoint: str,
  model: str,
  provider: nstr,
  status: z.enum(["ok", "failed", "low_confidence", "shadow"]),
  confidence: z.number().min(0).max(1).nullable(),
  error_type: nstr,
  usage: OperationUsage,
  cost_usd: Money.nullable(),
  latency_ms: Count.nullable(),
  generation_id: nstr,
  shadow: z.boolean(),
});

export const OperationRun = z.object({
  id: Id,
  session_id: Id,
  timeline_id: Id,
  turn_id: Id.nullable(),
  aspect: str,
  operation: str,
  trigger: z.enum(["turn", "afterwards", "alongside", "manual", "background", "tool_call"]),
  status: z.enum(["ok", "failed", "skipped", "escalated"]),
  skip_reason: z.enum(["disabled", "budget_spent", "not_needed", "no_input", "no_executor", "canceled"]).nullable(),
  result: z.unknown().nullable().meta({ description: "The typed result of the operation" }),
  refs: OpenMap.meta({ description: "The ids the run created or changed: memory ids, a summary revision, a tool call id" }),
  supersedes_run_id: Id.nullable(),
  settings_digest: str,
  input_digest: str,
  decided_by: z.enum(["executor", "person"]),
  started_at: ts,
  finished_at: ts.nullable(),
  attempt_count: Count,
  usage: OperationUsage,
  cost_usd: Money.nullable().meta({ description: "Null while any attempt is unpriced" }),
});

export const OperationRunDetail = OperationRun.extend({ attempts: z.array(OperationAttempt) });


export const TokenCountMethodWire = z.enum(["estimate", "o200k_base"]).meta({ description: "Local text encoding used for counting. Older hosts report estimate for character-based counts." });

export const ModelCatalogueKind = z.enum(["model", "provider", "link", "lab"]);
export const ModelCatalogueOrigin = z.enum(["shipped", "user", "patched"]);
export const ModelCatalogueOpKind = z.enum(["upsert", "unset", "hide", "reset"]);

export const ModelCatalogueRow = z.object({
  kind: ModelCatalogueKind,
  id: str.meta({ description: "A lab id, `<lab>/<card id>`, a provider id, or `<provider id>:<wire id>`" }),
  fields: OpenMap.meta({ description: "The merged fields of the row (snake_case keys as in the YAML files, never converted)" }),
  origin: ModelCatalogueOrigin.meta({ description: "`shipped` (only the shipped files), `user` (only the user file), `patched` (a shipped row the user file changes)" }),
  hidden: z.boolean(),
  enabled: z.boolean(),
  refused: nstr.meta({ description: "Why the row cannot be used (it stays listed), or null" }),
  inherited: OpenMap.optional().meta({ description: "Links only: for each field path, the layer its value comes from (`model`, `provider_default`, `link`, `user`); paths are never converted" }),
});

export const ModelCatalogue = z.object({
  labs: z.array(ModelCatalogueRow),
  models: z.array(ModelCatalogueRow),
  providers: z.array(ModelCatalogueRow),
  links: z.array(ModelCatalogueRow),
});

export const ModelCatalogueOp = z.object({
  kind: ModelCatalogueKind,
  op: ModelCatalogueOpKind.meta({ description: "`upsert` merges `patch` into the user layer; `unset` clears the keys of `patch` (their values are null); `hide` hides the row; `reset` drops the user layer's change of the row" }),
  id: str.min(1),
  patch: OpenMap.optional(),
});

export const ModelCatalogueCheck = z.object({ name: str, ok: z.boolean(), detail: str });

export const ModelCatalogueTestResult = z.object({
  ok: z.boolean(),
  latency_ms: Count,
  checks: z.array(ModelCatalogueCheck),
});


export const DocumentKindWire = z.enum(DOCUMENT_KINDS).meta({ description: "What is versioned: configuration documents or session-owned automation source (read through its catalogue)" });
export const VersionSourceWire = z.enum(VERSION_SOURCES).meta({ description: "Where the version came from" });

export const HistoryNote = z.enum(["skipped_too_large"]);

export const VersionSummary = z.object({
  kind: DocumentKindWire,
  key: str.meta({ description: "The document's key: `<scope>:<slug>` for an agent, `op_<operation>` for a prompt, the name of a skill, the id of an MCP server or of a UI plugin" }),
  version: int.meta({ description: "1.. per key: the revision number in this host's history, not a portable identity" }),
  content_hash: str,
  parent_version: int.nullable(),
  restored_from: int.nullable(),
  renamed_from: nstr,
  author: nstr.meta({ description: "The caller; null for a version recorded from a file edit" }),
  source: VersionSourceWire,
  note: nstr,
  redacted: z.boolean().meta({ description: "The content holds a `<redacted>` value: it can be viewed and compared, not restored" }),
  purged: z.boolean().meta({ description: "The content was hard-deleted with `versions.purge`" }),
  created_at: ts,
});

export const VersionKeySummary = z.object({
  key: str,
  latest_version: int,
  deleted: z.boolean().meta({ description: "The latest version is a tombstone: the document was deleted and can be restored" }),
  updated_at: ts,
});

export const VersionDocument = VersionSummary.extend({
  content: verbatim(OpenMap, "E4: the stored document, keys as the kind spells them (camelCase)").nullable(),
});

export const VersionChange = z.object({
  path: str.meta({ description: "A JSON pointer into the document" }),
  op: z.enum(["add", "remove", "replace"]),
  before: verbatim(z.unknown(), "E4: a value of the stored document").optional(),
  after: verbatim(z.unknown(), "E4: a value of the stored document").optional(),
});

export const VersionHunk = z.object({ old_start: int, old_lines: int, new_start: int, new_lines: int, lines: z.array(str) });

export const VersionDiff = z.object({
  from: z.union([int, z.literal("builtin")]).meta({ description: "The version compared from (`builtin` for a prompt's shipped text)" }),
  to: z.union([int, z.literal("builtin")]),
  identical: z.boolean(),
  changes: z.array(VersionChange),
  text: z.array(z.object({ path: str, hunks: z.array(VersionHunk) })),
});


const NAMED: Readonly<Record<string, z.ZodType>> = {
  Caller,
  Session,
  Timeline: TimelineView,
  Turn,
  AiMessagePart,
  AiMessage,
  Message,
  ToolCall,
  TurnSeparator,
  TranscriptTurn,
  Request,
  WaitingOn,
  File: FileView,
  FileUnit,
  Fact,
  MemoryLabel,
  Tombstone,
  PendingApproval,
  Answer,
  Ask,
  Job,
  IssueLink,
  Issue,
  IssueEvent,
  Terminal,
  TerminalShell,
  Project,
  ProjectRepo,
  ProjectPerson,
  ProjectDetail,
  ProjectContextSummary,
  WorkspaceRepo,
  Workspace,
  WorkspaceCreatedRepo,
  WorkspaceCreated,
  LineageRef,
  WorkspaceLineage,
  Feedback,
  Tally,
  Summary,
  UsageRow,
  SessionUsage,
  SessionContext,
  SessionInspect,
  PromptSnapshot,
  SessionWorkspace,
  SessionProject,
  TurnCall,
  OperationCatalogue,
  OperationRun,
  OperationRunDetail,
  OperationAttempt,
  ModelCatalogue,
  ModelCatalogueRow,
  HistoryHit,
  MemoryHit,
  Pricing,
  ModelOffering,
  TraceNode,
  SessionType,
  TypeSettings,
  SessionSettingsView,
  SessionSettingsLayer,
  HostDescription,
  HostReport,
  Features,
  Explained,
  VersionSummary,
  VersionKeySummary,
  VersionDocument,
  VersionDiff,
};

for (const [id, schema] of Object.entries(NAMED)) {
  z.globalRegistry.add(schema, { id });
}


export const AssignmentResult = z.object({
  job_id: Id,
  call_id: nstr,
  tool: nstr.optional(),
  status: AssignmentResultStatus,
  session_id: nstr,
  issue: int.nullable(),
  summary: z.string().meta({ description: "The first non-empty line of the text, cut to 200 characters" }),
  text: z.string().meta({ description: "The subagent's own output or error, as sent to the agent (capped there), unescaped" }),
});
export type AssignmentResult = z.infer<typeof AssignmentResult>;

/** Legacy public aliases share the canonical schemas and values. */
export const DELEGATE_RESULT_STATUSES = ASSIGNMENT_RESULT_STATUSES;
export const DelegateResultStatus = AssignmentResultStatus;
export type DelegateResultStatus = AssignmentResultStatus;
export const DelegateResult = AssignmentResult;
export type DelegateResult = AssignmentResult;
