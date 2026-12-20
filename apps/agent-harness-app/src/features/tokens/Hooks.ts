import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";

export const TOKEN_COUNT_DEBOUNCE_MS = 400;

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
