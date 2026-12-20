import { z } from "zod";

import { defineMethod, methodsOf } from "../Method";
import { Scope } from "../Scopes";
import { HARNESS_PREFIX } from "../wire/Prefixes";
import { OperationCatalogue } from "../wire/Views";

export const operations = methodsOf([
  defineMethod({
    method: "operations.catalogue",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/operations/catalogue`, status: 200 },
    summary: "The six aspects and their operations: ids, prompt ids, allowed and implemented endpoint kinds, default executor chain, the JSON Schema of the options and the parameters of the prompt",
    params: z.strictObject({}),
    result: OperationCatalogue,
    errors: [],
    scope: Scope.Any,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
]);
