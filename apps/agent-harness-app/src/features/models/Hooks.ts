import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { MethodParams, MethodResult } from "@agent-harness/client-sdk";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import type { ModelCatalogue } from "./Catalogue";


export type CatalogueOp = MethodParams<"model_catalogue.apply">["ops"][number];
export type TestResult = MethodResult<"model_catalogue.test">;

export function useModelCatalogue() {
  const client = useClient();
  return useQuery<ModelCatalogue>({ queryKey: keys.modelCatalogue.all, queryFn: () => client.modelCatalogue.read({}) });
}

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

export function useTestConnection() {
  const client = useClient();
  return useMutation({ mutationFn: (target: { readonly provider: string } | { readonly link: string }): Promise<TestResult> => client.modelCatalogue.test(target) });
}
