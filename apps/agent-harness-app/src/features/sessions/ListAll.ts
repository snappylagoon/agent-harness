export const LIST_PAGE_CAP = 25;

type Page<T> = { items: T[]; nextCursor?: string | null };

interface SessionLister<T, P> {
  sessions: { list(params: P & { limit: number; cursor?: string }): Promise<Page<T>> };
}

export async function listAllSessions<T, P extends object>(client: SessionLister<T, P>, params: P): Promise<T[]> {
  const rows: T[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < LIST_PAGE_CAP; page++) {
    const result = await client.sessions.list({ ...params, limit: 200, ...(cursor === undefined ? {} : { cursor }) });
    rows.push(...result.items);
    if (result.nextCursor === null || result.nextCursor === undefined) {
      break;
    }
    cursor = result.nextCursor;
  }
  return rows;
}
