import type { ReactNode } from "react";
import { useContext } from "react";

import { ProblemAlert } from "@/components/ProblemAlert";
import { Spinner } from "@/components/ui/spinner";

import { messageOf } from "../../lib/Errors";
import { findAspect } from "../operations/Catalogue";
import { useOperationsCatalogue } from "../operations/Hooks";
import type { Dict as OperationDict } from "../operations/Settings";
import type { ViewScope } from "../operations/ViewScopes";
import { SETTINGS_SEARCH_ACTIVE, SettingsSearchContext } from "./Group";
import { OperationPromptSettings, OperationSettings, isCompaction } from "./OperationCard";
import { DefaultModel, OPERATIONS_PATH } from "./OperationsView";
import { getIn, setIn } from "./TypeSettings";
import type { Dict } from "./TypeSettings";


export const PartKind = { Settings: "settings", Operation: "operation", Prompts: "prompts" } as const;
export type PartKind = (typeof PartKind)[keyof typeof PartKind];

const PART_TITLE: Readonly<Record<PartKind, string>> = { [PartKind.Settings]: "Settings", [PartKind.Operation]: "Operation", [PartKind.Prompts]: "Prompts" };

/** One of the three kinds of content on a tab, with a heading that sets it apart: what the session does, how an operation runs, and what the operation is told. */
export function Part({ kind, title = PART_TITLE[kind], children }: { kind: PartKind; title?: string; children: ReactNode }) {
  const query = useContext(SettingsSearchContext);
  return (
    <div data-slot="settings-part" data-part={kind} role="group" aria-label={title} className={`flex flex-col gap-4 ${query.trim() !== "" ? SETTINGS_SEARCH_ACTIVE : ""}`}>
      <h2 className="border-b pb-1.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase">{title}</h2>
      {children}
    </div>
  );
}

/** The Operation and Prompts parts of one scope, from the catalogue. */
export function OperationParts({ scope, draft, edit, defaultModel = false, promptsLead = null }: { scope: ViewScope; draft: Dict; edit: (next: Dict) => void; defaultModel?: boolean; promptsLead?: ReactNode }) {
  const catalogue = useOperationsCatalogue();
  if (catalogue.isError) return <ProblemAlert message={messageOf(catalogue.error)} />;
  if (catalogue.isPending) return <Spinner className="size-4" />;
  const aspect = findAspect(catalogue.data, scope.aspect);
  if (aspect === undefined) return null;
  const stored = getIn(draft, OPERATIONS_PATH);
  const value = typeof stored === "object" && stored !== null && !Array.isArray(stored) ? (stored as OperationDict) : undefined;
  const change = (next: OperationDict): void => edit(setIn(draft, OPERATIONS_PATH, Object.keys(next).length === 0 ? undefined : next));
  const only = scope.operation;
  const many = only === undefined && aspect.operations.length > 1;
  return (
    <>
      <Part kind={PartKind.Operation} title={many ? "Operations" : "Operation"}>
        {defaultModel ? <DefaultModel value={value} onChange={change} /> : null}
        <OperationSettings aspect={aspect} {...(only === undefined ? {} : { only })} value={value} onChange={change} />
      </Part>
      {isCompaction(aspect) ? null : (
        <Part kind={PartKind.Prompts}>
          {promptsLead}
          <OperationPromptSettings aspect={aspect} {...(only === undefined ? {} : { only })} value={value} onChange={change} />
        </Part>
      )}
    </>
  );
}
