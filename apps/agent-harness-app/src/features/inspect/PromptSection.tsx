import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { isAgentError } from "@agent-harness/client-sdk";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { formatTime, formatTokens } from "../../lib/Format";
import type { InspectResult } from "./InspectPanel";
import { estimateTokens, formatPrompt, promptStepOf, type PromptSnapshotView } from "./PromptText";

const NO_PROMPT = "This step has no stored prompt. It ran before prompts were recorded.";
const NOT_FOUND = "The stored prompt was not found.";
const NO_STEP = "This turn made no model call, so it has no prompt to show.";

function CopyPrompt({ snapshot }: { readonly snapshot: PromptSnapshotView }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      onClick={() => {
        navigator.clipboard.writeText(formatPrompt(snapshot)).then(() => setCopied(true)).catch(() => {});
      }}
    >
      {copied ? "Copied" : "Copy the prompt"}
    </Button>
  );
}

function Snapshot({ snapshot }: { readonly snapshot: PromptSnapshotView }) {
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p data-slot="prompt-note" className="text-muted-foreground">Recorded when the step ran. {formatTime(snapshot.createdAt)}</p>
        <CopyPrompt snapshot={snapshot} />
      </div>
      <section aria-label="System" className="flex flex-col gap-2">
        <h3 className="font-medium">System</h3>
        <ol className="flex flex-col gap-2">
          {snapshot.systemParts.map((part, index) => (
            <li key={`${index}-${part.name}`} data-slot="prompt-part" data-kind={part.kind} className="flex flex-col gap-1">
              <div className="flex items-center gap-2">
                <Badge variant="secondary">{part.kind}</Badge>
                <span className="min-w-0 truncate font-medium">{part.name}</span>
                <span data-slot="prompt-tokens" className="ml-auto tabular-nums text-muted-foreground">{formatTokens(estimateTokens(part.text))} tokens</span>
              </div>
              <pre className="max-h-64 overflow-auto rounded-md bg-muted p-2 text-xs whitespace-pre-wrap">{part.text}</pre>
            </li>
          ))}
        </ol>
      </section>
      <section aria-label="Tools" className="flex flex-col gap-2">
        <h3 className="font-medium">Tools</h3>
        <ul className="flex flex-col gap-2">
          {snapshot.tools.map((tool) => (
            <li key={tool.name} data-slot="prompt-tool" data-name={tool.name} className="flex flex-col gap-1">
              <span className="font-medium">{tool.name}</span>
              {tool.description === null || tool.description === undefined ? null : <p className="text-muted-foreground">{tool.description}</p>}
              <details>
                <summary className="cursor-pointer text-muted-foreground">Parameters</summary>
                <pre className="max-h-64 overflow-auto rounded-md bg-muted p-2 text-xs">{JSON.stringify(tool.parameters, null, 2)}</pre>
              </details>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

/** The stored prompt of the last step of the chosen turn: the system parts, the tool declarations and a copy button. */
export function PromptSection({ sessionId, inspect, turnId }: { readonly sessionId: string; readonly inspect: InspectResult; readonly turnId: string | null }) {
  const client = useClient();
  const picked = promptStepOf(inspect, turnId);
  const digest = picked?.digest ?? null;
  const query = useQuery({
    queryKey: keys.sessions.promptSnapshot(sessionId, digest ?? ""),
    queryFn: () => client.sessions.promptSnapshot.get({ sessionId, digest: digest as string }),
    enabled: digest !== null,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
  const root = "flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-3 text-sm";
  const note = (text: string, alert = false) => <p data-testid="inspect-prompt" role={alert ? "alert" : "status"} className="p-3 text-sm text-muted-foreground">{text}</p>;
  if (picked === null) return note(NO_STEP);
  if (digest === null) return note(NO_PROMPT);
  if (query.isError) {
    return note(isAgentError(query.error) && query.error.code === AiErrorCode.PromptSnapshotNotFound ? NOT_FOUND : "The stored prompt could not be loaded.", true);
  }
  if (query.data === undefined) return note("Loading the stored prompt...");
  return (
    <div data-testid="inspect-prompt" data-session={sessionId} data-turn={turnId ?? ""} className={root}>
      <Snapshot snapshot={query.data} />
    </div>
  );
}
