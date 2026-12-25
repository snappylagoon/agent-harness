import type { AgentClient } from "@agent-harness/client-sdk";

type Params = Parameters<AgentClient["sessions"]["transcript"]>[0];
type Page = Awaited<ReturnType<AgentClient["sessions"]["transcript"]>>;

/** The newest page of a thread. Its items are still oldest first. */
export function readNewestTurns(client: AgentClient, params: Omit<Params, "order" | "cursor">): Promise<Page> {
  return client.sessions.transcript({ ...params, order: "desc" });
}

/** Every turn of the active branch, oldest first: for sums, which one page would cut short. */
export async function readEveryTurn(client: AgentClient, sessionId: string): Promise<Page["items"]> {
  const items: Page["items"][number][] = [];
  let cursor: string | null = null;
  do {
    const page: Page = await client.sessions.transcript({ sessionId, limit: 200, lean: true, ...(cursor === null ? {} : { cursor }) });
    items.push(...page.items);
    cursor = page.nextCursor ?? null;
  } while (cursor !== null);
  return items;
}
