import type { MethodResult } from "@agent-harness/client-sdk";

// The operations' table as the host serves it (`operations.catalogue`). The app keeps no copy: ids, aspects, prompts, endpoints and option schemas come from
// this answer, and these pure helpers read it.

export type OperationCatalogue = MethodResult<"operations.catalogue">;
export type CatalogueAspect = OperationCatalogue["aspects"][number];
export type CatalogueOperation = CatalogueAspect["operations"][number];

export const findAspect = (catalogue: OperationCatalogue, aspect: string): CatalogueAspect | undefined => catalogue.aspects.find((one) => one.id === aspect);

export const findOperation = (catalogue: OperationCatalogue, id: string): CatalogueOperation | undefined =>
  catalogue.aspects.flatMap((aspect) => aspect.operations).find((one) => one.id === id);

/** The endpoint kinds every operation of the aspect allows: what an aspect-level chain may name. */
export function sharedEndpoints(aspect: CatalogueAspect): readonly string[] {
  const [first, ...rest] = aspect.operations;
  return first === undefined ? [] : first.endpoints.filter((kind) => rest.every((one) => one.endpoints.includes(kind)));
}

const words = (text: string): string => text.replaceAll("_", " ");
const capital = (text: string): string => (text === "" ? text : text[0]!.toUpperCase() + text.slice(1));

/** The name a person reads for an operation: "Memory extract" for `memory.extract` (made from the id, so a new operation needs no label). */
export const operationLabel = (operation: Pick<CatalogueOperation, "aspect" | "operation">): string => capital(words(`${operation.aspect} ${operation.operation}`));
