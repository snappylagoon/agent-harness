import { useMemo } from "react";
import { SparkleIcon } from "lucide-react";

import { AiIcon } from "../models/AiIcon";
import { AiIconScope } from "../models/AiIcons";
import { useOfferings } from "../models/Offerings";
import { detailLine, formatElapsed, timeOfDay } from "../subagents/Rows";
import { chipGroups, entryOf, shortName } from "./Models";

export function ReplyMetadata({ label, address, totalTokens, endedAt, elapsedMs, slot = "reply-metadata" }: {
  readonly label: string;
  readonly address: string | null | undefined;
  readonly totalTokens: number | undefined;
  readonly endedAt?: string | null | undefined;
  readonly elapsedMs?: number | null | undefined;
  readonly slot?: string;
}) {
  const offerings = useOfferings();
  const model = useMemo(() => {
    if (!address) return "";
    const entries = (offerings.data ?? []).map(entryOf);
    const entry = entries.find((one) => one.address === address);
    return entry === undefined ? (address.split(":").at(-1) ?? address)
      : shortName(entry, chipGroups(entries).find((one) => one.id === entry.groupId));
  }, [address, offerings.data]);
  const ended = timeOfDay(endedAt ?? null);
  const detail = [
    detailLine({ agent: label, model, tokens: totalTokens ?? 0 }),
    ended === "" ? "" : `Ended ${ended}`,
    elapsedMs == null || !Number.isFinite(elapsedMs) ? "" : formatElapsed(elapsedMs),
  ].filter(Boolean).join(" · ");

  return (
    <span data-slot={slot} className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
      {address ? <AiIcon modelId={address} scope={AiIconScope.Lab} className="size-3.5 shrink-0" fallback={<SparkleIcon aria-hidden data-ai-default className="size-3.5 shrink-0" />} /> : null}
      <span>{detail}</span>
    </span>
  );
}
