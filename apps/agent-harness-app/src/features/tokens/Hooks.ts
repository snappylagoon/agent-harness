import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";

/** How long a text must stay unchanged before it is counted: a person typing is not counted on every key. */
export const TOKEN_COUNT_DEBOUNCE_MS = 400;

/**
 * The estimated tokens of some texts as they stand after the person stopped typing (`tokens.count`, the host's one counter). `counts` keeps the previous
 * answer while the next is on its way; it is empty (and the query off) while every text is empty. Use it under any field that becomes context: a skill draft,
 * an instruction. A failure shows as `error`; the caller reports it with `notifyError`.
 */
export function useTokenCount(texts: readonly string[], delayMs: number = TOKEN_COUNT_DEBOUNCE_MS) {
  const client = useClient();
  const [settled, setSettled] = useState(texts);
  const same = texts.length === settled.length && texts.every((text, at) => text === settled[at]);
  useEffect(() => {
    if (same) {
      return undefined;
    }
    const timer = setTimeout(() => setSettled(texts), delayMs);
    return () => clearTimeout(timer);
  }, [same, texts, delayMs]);
  const wanted = settled.some((text) => text !== "");
  const query = useQuery({
    queryKey: keys.tokens.count(settled),
    queryFn: () => client.tokens.count({ texts: [...settled] }),
    enabled: wanted,
    placeholderData: (previous) => previous,
    retry: false,
  });
  return { counts: wanted ? (query.data?.counts ?? null) : [], method: query.data?.method ?? null, pending: !same || query.isFetching, error: query.error };
}
