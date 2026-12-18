/**
 * What a session is made of: plain values, one module per concept. This layer imports no other part of `sessions/`
 * beyond its own records, and no database: a mapping puts these onto tables, and the zod schemas validate a value
 * wherever it crosses an edge.
 *
 * Four groups, four lifetimes:
 *
 * - configuration: `Session`, `Settings`
 * - the record (append-only, every branch): `Timeline`, `Turn`, `Message`
 * - in flight (the one mutable table): `ToolCall`
 * - written about the record: `Summary`, `Memory`
 *
 * What the loop already names is reused, never repeated: a call's state is `AiToolCallState`, a part's kind is
 * `AiContentKind`, a budget is `AiLoopBudget`. Records are mutable because the mapping has to set attributes on them;
 * that a turn's rows are only ever appended is the operations' rule, not the type's.
 */
export * from "./ApiToken";
export * from "./Embedding";
export * from "./Feedback";
export * from "./File";
export * from "./FileUnit";
export * from "./Init";
export * from "./ApprovalAsk";
export * from "./ApprovalClaim";
export * from "./Job";
export * from "./Memory";
export * from "./MemoryLabel";
export * from "./BrowserProfile";
export * from "./ComputerProfile";
export * from "./Lineage";
export * from "./ToolGroup";
export * from "./PluginData";
export * from "./Message";
export * from "./OperationRun";
export * from "./QueueLease";
export * from "./TurnAction";
export * from "./Request";
export * from "./Secret";
export * from "./Session";
export * from "./LegacyConfig";
export * from "./Settings";
export * from "./SubAgentLife";
export * from "./Summary";
export * from "./Timeline";
export * from "./ToolCall";
export * from "./Turn";
export * from "./Usage";
export * from "./SessionAgent";
export * from "./Issue";
export * from "./IssueEvent";
export * from "./IssueLabel";
export * from "./IssueLink";
export * from "./Project";
export * from "./ProjectPerson";
export * from "./SessionProject";
export * from "./SessionFolder";
export * from "./Version";
export * from "./SessionView";
export { selfEditJobRecord, type SelfEditJobRecord } from "./SelfEditJob";
export * from "./AutomationScript";
