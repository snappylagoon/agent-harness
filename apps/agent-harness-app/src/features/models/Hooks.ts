import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { MethodParams, MethodResult } from "@agent-harness/client-sdk";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import type { ModelCatalogue } from "./Catalogue";

// The catalogue's data: the rows (`model_catalogue.read`), the edit (`model_catalogue.apply`) and the connection test (`model_catalogue.test`).

export type CatalogueOp = MethodParams<"model_catalogue.apply">["ops"][number];
export type TestResult = MethodResult<"model_catalogue.test">;

export function useModelCatalogue() {
  const client = useClient();
  return useQuery<ModelCatalogue>({ queryKey: keys.modelCatalogue.all, queryFn: () => client.modelCatalogue.read({}) });
}

/** Applies ops, all or none. After it the model selector (`keys.models`), the catalogue and the cost screens (`keys.usage`) are read again. */
export function useApplyOps() {
  const client = useClient();
  const queries = useQueryClient();
  return useMutation({
    mutationFn: (ops: readonly CatalogueOp[]) => client.modelCatalogue.apply({ ops: [...ops] }),
    onSuccess: async () => {
      await Promise.all([queries.invalidateQueries({ queryKey: keys.modelCatalogue.all }), queries.invalidateQueries({ queryKey: keys.models }), queries.invalidateQueries({ queryKey: keys.usage.all })]);
    },
  });
}

/** Tests the connection of a provider or the link of a provider model. It calls no model. */
export function useTestConnection() {
  const client = useClient();
  return useMutation({ mutationFn: (target: { readonly provider: string } | { readonly link: string }): Promise<TestResult> => client.modelCatalogue.test(target) });
}
