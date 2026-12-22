import type { MethodResult } from "@agent-harness/client-sdk";
import { OPERATIONS } from "../../../../../packages/core/src/operations/Names";


export type OperationCatalogue = MethodResult<"operations.catalogue">;
export type CatalogueAspect = OperationCatalogue["aspects"][number];
export type CatalogueOperation = CatalogueAspect["operations"][number];

export const findAspect = (catalogue: OperationCatalogue, aspect: string): CatalogueAspect | undefined => catalogue.aspects.find((one) => one.id === aspect);

export const findOperation = (catalogue: OperationCatalogue, id: string): CatalogueOperation | undefined =>
  catalogue.aspects.flatMap((aspect) => aspect.operations).find((one) => one.id === id);

export function sharedEndpoints(aspect: CatalogueAspect): readonly string[] {
  const [first, ...rest] = aspect.operations;
  return first === undefined ? [] : first.endpoints.filter((kind) => rest.every((one) => one.endpoints.includes(kind)));
}

const words = (text: string): string => text.replaceAll("_", " ");
const capital = (text: string): string => (text === "" ? text : text[0]!.toUpperCase() + text.slice(1));

const OPERATION_LABELS: Readonly<Record<string, string>> = {
  [OPERATIONS["summaries.session"].id]: "Session summary",
  [OPERATIONS["compaction.context"].id]: "Compaction",
  [OPERATIONS["summaries.turn"].id]: "Turn summarization (search)",
  [OPERATIONS["summaries.commit"].id]: "Commit message (Git panel)",
};

export const operationLabel = (operation: Pick<CatalogueOperation, "aspect" | "operation">): string =>
  OPERATION_LABELS[`${operation.aspect}.${operation.operation}`] ?? capital(words(`${operation.aspect} ${operation.operation}`));
