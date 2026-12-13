import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { isAgentError } from "@agent-harness/client-sdk";

import { ProblemAlert } from "@/components/ProblemAlert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { messageOf } from "../../lib/Errors";
import { operationLabel } from "../operations/Catalogue";
import type { CatalogueAspect, CatalogueOperation } from "../operations/Catalogue";
import { OperationField, readField, setField } from "../operations/Settings";
import type { Dict } from "../operations/Settings";
import { SettingsGroup, SettingsRow } from "./Group";
import { GlobalPromptEditor, TypePromptEditor } from "./OperationPromptEditor";
import { PROMPT_SOURCE_LABEL, promptScopeOf, sourceOf } from "./SessionPrompts";

// The prompts of an operation card (docs/APP.md, "Sessions: Operations"): one row per operation of the aspect, with where the text of this type comes from. A
// type's own text goes into the draft of its settings (saved with Save settings); the global file is written at once.

/** A host with no prompts folder answers 501: the card says so. */
const notConfigured = (error: unknown): boolean => isAgentError(error) && error.status === 501;

type Open = { readonly operation: CatalogueOperation; readonly layer: "type" | "global" };

export function OperationPrompts({ aspect, value, onChange }: { aspect: CatalogueAspect; value: Dict | undefined; onChange: (next: Dict) => void }) {
  const client = useClient();
  const list = useQuery({ queryKey: keys.prompts.list, queryFn: async () => (await client.prompts.list({})).items, retry: false });
  const [open, setOpen] = useState<Open | null>(null);
  const items = list.data ?? [];
  const rows = aspect.operations.flatMap((operation) => {
    const item = items.find((one) => one.id === operation.promptId);
    return item === undefined ? [] : [{ operation, item }];
  });
  const storedOf = (operation: CatalogueOperation): unknown => readField(value, promptScopeOf(aspect, operation), OperationField.Prompt);
  return (
    <div className="flex flex-col gap-2" data-slot="operation-prompts">
      {list.isError ? notConfigured(list.error) ? <ProblemAlert title="Prompts are not set up" message="This engine keeps no prompts folder: its operations use the built-in prompts." /> : <ProblemAlert message={messageOf(list.error)} /> : null}
      {list.isPending ? <Spinner className="size-4" /> : null}
      {rows.length === 0 ? null : (
        <SettingsGroup label={`${aspect.title} prompts`}>
          {rows.map(({ operation, item }) => {
            const label = operationLabel(operation);
            const source = sourceOf(storedOf(operation), item);
            return (
              <SettingsRow
                key={operation.id}
                label={label}
                description={item.description}
                source={<Badge variant={source === "type" ? "default" : source === "refused" ? "destructive" : source === "global" ? "secondary" : "outline"} className="w-fit" data-slot="prompt-source">{PROMPT_SOURCE_LABEL[source]}</Badge>}
              >
                <Button type="button" size="sm" variant="outline" aria-label={`Edit ${label} for this type`} onClick={() => setOpen({ operation, layer: "type" })}>
                  Edit for this type
                </Button>
                <Button type="button" size="sm" variant="outline" aria-label={`Edit ${label} globally`} onClick={() => setOpen({ operation, layer: "global" })}>
                  Edit global
                </Button>
              </SettingsRow>
            );
          })}
        </SettingsGroup>
      )}
      <Dialog open={open !== null} onOpenChange={(next) => (next ? undefined : setOpen(null))}>
        {open === null ? null : (
          <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-auto sm:max-w-3xl">
            <DialogHeader>
              <DialogTitle>{open.layer === "type" ? `${operationLabel(open.operation)} prompt for this type` : `${operationLabel(open.operation)} prompt, global file`}</DialogTitle>
              <DialogDescription>
                {open.layer === "type" ? "Goes into the settings; press Save settings to keep it." : `Saved immediately. Every session type without its own ${operationLabel(open.operation).toLowerCase()} prompt uses it.`}
              </DialogDescription>
            </DialogHeader>
            {open.layer === "global" ? (
              <GlobalPromptEditor id={open.operation.promptId} />
            ) : (
              <TypePromptEditor
                id={open.operation.promptId}
                stored={storedOf(open.operation)}
                onApply={(next) => {
                  onChange(setField(value, promptScopeOf(aspect, open.operation), OperationField.Prompt, next));
                  setOpen(null);
                }}
              />
            )}
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}
