import { UsageError } from "./Args";
import { flag } from "./Command";
import type { Context } from "./Command";

export const PAGE_FLAGS = [
  flag("limit", "number", "Page size (the server's default when omitted)", { value: "<n>" }),
  flag("cursor", "string", "Continue after this cursor", { value: "<cursor>" }),
  flag("all", "boolean", "Follow the cursor until the end and print every item"),
] as const;

export type PageRequest = { readonly limit?: number; readonly cursor?: string };
export type PageResult<T> = { readonly items: readonly T[]; readonly nextCursor: string | null };

export async function paged<T>(ctx: Context, fetchPage: (extra: PageRequest) => Promise<PageResult<T>>): Promise<PageResult<T>> {
  const limit = ctx.flags.number("limit");
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
    throw new UsageError("--limit is a whole number of 1 or more");
  }
  let cursor = ctx.flags.string("cursor");
  const request = (): PageRequest => ({ ...(limit === undefined ? {} : { limit }), ...(cursor === undefined ? {} : { cursor }) });
  let page = await fetchPage(request());
  if (!ctx.flags.bool("all")) {
    if (page.nextCursor !== null && !ctx.json) {
      ctx.note(`more: --cursor ${page.nextCursor}`);
    }
    return page;
  }
  const items = [...page.items];
  while (page.nextCursor !== null && page.nextCursor !== cursor) {
    cursor = page.nextCursor;
    page = await fetchPage(request());
    items.push(...page.items);
  }
  return { items, nextCursor: null };
}
