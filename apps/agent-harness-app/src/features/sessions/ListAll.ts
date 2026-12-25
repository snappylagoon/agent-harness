import type { QueryClient, QueryKey } from "@tanstack/react-query";

export const LIST_PAGE_CAP = 25;

type Page<T> = { items: T[]; nextCursor?: string | null };

interface SessionLister<T, P> {
  sessions: { list(params: P & { limit: number; cursor?: string }): Promise<Page<T>> };
}

export async function listAllSessions<T, P extends object>(client: SessionLister<T, P>, params: P, onFirstPage?: (rows: T[]) => void): Promise<T[]> {
  const rows: T[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < LIST_PAGE_CAP; page++) {
    const result = await client.sessions.list({ ...params, limit: 200, ...(cursor === undefined ? {} : { cursor }) });
    rows.push(...result.items);
    if (result.nextCursor === null || result.nextCursor === undefined) {
      break;
    }
    cursor = result.nextCursor;
    if (page === 0) {
      onFirstPage?.([...rows]);
    }
  }
  return rows;
}

/** A first load caches page one at once; a refresh keeps the cached rows until every page is read. */
export function drawingFirstPage<T, P extends object>(queries: QueryClient, queryKey: QueryKey, client: SessionLister<T, P>, params: P): () => Promise<T[]> {
  return () => listAllSessions(client, params, queries.getQueryData(queryKey) === undefined ? (rows) => queries.setQueryData(queryKey, rows) : undefined);
}
