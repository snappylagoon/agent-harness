
import { decimalAdd } from "@agent-harness/agent";
import { OPERATION_IDS, OPERATIONS } from "@agent-harness/core";
import type { SessionMessageContext, SessionPromptSnapshot, SessionMessageUsage, SessionUsageItem } from "@agent-harness/sessions";
import { OperationUsageGroup, usageTotals } from "@agent-harness/sessions/repositories/Usage";
import type { ISessionUsageRepository, UsageTotals } from "@agent-harness/sessions/RepositoryContracts";
import { SessionMessageContextEntity, SessionPromptSnapshotEntity, SessionMessageUsageEntity, SessionUsageItemEntity } from "../Entities";
import type { UsageFilter, UsageRow } from "@agent-harness/sessions/RepositoryContracts";
import type { MikroUnit } from "../Unit";
import { allOf, inList, select } from "./Support";
import { overFilter } from "./Turns";

export class MikroSessionUsageRepository implements ISessionUsageRepository {
  constructor(private readonly unit: MikroUnit) {}

  async record(usage: SessionMessageUsage, items: readonly SessionUsageItem[]): Promise<boolean> {
    const held = await this.unit.one<SessionMessageUsage>(SessionMessageUsageEntity, { turnId: usage.turnId, messageId: usage.messageId });
    if (held !== null) {
      return false;
    }
    usage.createdAt ??= this.unit.now();
    await this.unit.insert(SessionMessageUsageEntity, usage);
    for (const item of items) {
      await this.unit.insert(SessionUsageItemEntity, item);
    }
    return true;
  }

  async remove(turnId: string, messageId: string): Promise<void> {
    await this.unit.delete(SessionUsageItemEntity, { turnId, messageId });
    await this.unit.delete(SessionMessageContextEntity, { turnId, messageId });
    await this.unit.delete(SessionMessageUsageEntity, { turnId, messageId });
  }

  async recordContext(context: SessionMessageContext): Promise<void> {
    if ((await this.unit.one<SessionMessageContext>(SessionMessageContextEntity, { turnId: context.turnId, messageId: context.messageId })) !== null) {
      return;
    }
    context.createdAt ??= this.unit.now();
    await this.unit.insert(SessionMessageContextEntity, context);
  }

  async recordPromptSnapshot(snapshot: SessionPromptSnapshot): Promise<void> {
    if ((await this.promptSnapshot(snapshot.tenant, snapshot.digest)) !== null) {
      return;
    }
    snapshot.createdAt ??= this.unit.now();
    await this.unit.insert(SessionPromptSnapshotEntity, snapshot);
  }

  async promptSnapshot(tenant: string, digest: string): Promise<SessionPromptSnapshot | null> {
    return await this.unit.one<SessionPromptSnapshot>(SessionPromptSnapshotEntity, { tenant, digest });
  }

  async contextsOfTurns(turnIds: readonly string[]): Promise<SessionMessageContext[]> {
    return turnIds.length === 0 ? [] : await this.unit.rows<SessionMessageContext>(SessionMessageContextEntity, { turnId: { $in: [...turnIds] } });
  }

  async callsOfTurns(turnIds: readonly string[]): Promise<SessionMessageUsage[]> {
    return turnIds.length === 0 ? [] : await this.unit.rows<SessionMessageUsage>(SessionMessageUsageEntity, { turnId: { $in: [...turnIds] } });
  }

  async reportByOperation(
    where: UsageFilter,
    options: { readonly group: OperationUsageGroup; readonly startedFrom?: Date | null; readonly startedTo?: Date | null },
  ): Promise<readonly UsageRow[]> {
    const clause = allOf([
      inList("session_message_usage.purpose", [...OPERATION_IDS]),
      ...overFilter(this.unit.dialect, where),
      options.startedFrom == null ? undefined : { text: "session_message_usage.at >= ?", params: [options.startedFrom.getTime()] },
      options.startedTo == null ? undefined : { text: "session_message_usage.at < ?", params: [options.startedTo.getTime()] },
    ]);
    const found = await select<Record<string, unknown>>(
      this.unit,
      `select session_message_usage.purpose as "purpose", session_message_usage.session_id as "sessionId", session_message_usage.input_tokens as "inputTokens", ` +
        `session_message_usage.output_tokens as "outputTokens", session_message_usage.cost_usd as "costUsd", session_message_usage.priced as "priced" ` +
        `from session_message_usage inner join sessions on sessions.id = session_message_usage.session_id where ${clause.text}`,
      clause.params,
    );
    const groups = new Map<string, Record<string, unknown>[]>();
    for (const row of found) {
      const purpose = String(row["purpose"]);
      const key = options.group === OperationUsageGroup.Aspect ? (OPERATIONS[purpose as keyof typeof OPERATIONS]?.aspect ?? purpose) : purpose;
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }
    const rows = [...groups.entries()].map(([key, members]): UsageRow => ({
      key,
      sessions: new Set(members.map((row) => String(row["sessionId"]))).size,
      turns: members.length,
      inputTokens: members.reduce((total, row) => total + Number(row["inputTokens"]), 0),
      outputTokens: members.reduce((total, row) => total + Number(row["outputTokens"]), 0),
      costUsd: decimalSum(members.map((row) => (row["costUsd"] as string | null) ?? null)),
      unpricedTurns: members.filter((row) => !row["priced"]).length,
    }));
    return rows.sort((a, b) => Number(b.costUsd) - Number(a.costUsd) || String(a.key).localeCompare(String(b.key)));
  }

  async totalsOfTurns(turnIds: readonly string[]): Promise<UsageTotals> {
    if (turnIds.length === 0) {
      return usageTotals();
    }
    return totalsOf(await this.unit.rows<SessionMessageUsage>(SessionMessageUsageEntity, { turnId: { $in: [...turnIds] } }));
  }
}

function decimalSum(values: Iterable<string | null | undefined>): string {
  let total = "0";
  for (const value of values) {
    if (value !== null && value !== undefined) {
      total = decimalAdd(total, value);
    }
  }
  return total;
}

function totalsOf(rows: readonly SessionMessageUsage[]): UsageTotals {
  const sum = (pick: (row: SessionMessageUsage) => number): number => rows.reduce((total, row) => total + pick(row), 0);
  return usageTotals({
    messages: rows.length,
    inputTokens: sum((row) => row.inputTokens),
    outputTokens: sum((row) => row.outputTokens),
    cacheReadTokens: sum((row) => row.cacheReadTokens),
    cacheWriteTokens: sum((row) => row.cacheWriteTokens),
    costUsd: decimalSum(rows.map((row) => row.costUsd)),
    unpricedMessages: rows.filter((row) => !row.priced).length,
  });
}
