import { describe, expect, test } from "bun:test";
import { operationCatalogue } from "@agent-harness/host/OperationCatalogue";
import { demoCatalogue } from "@agent-harness/app/demo/Operations";
import { scopesOf } from "@agent-harness/app/features/operations/ViewScopes";
import { SessionsView } from "@agent-harness/app/features/operations/View";
import { OPERATIONS } from "../../packages/core/src/operations/Names";


type Listed = { readonly aspects: readonly { readonly id: string; readonly title: string; readonly operations: readonly { readonly id: string }[] }[] };

const catalogues: readonly (readonly [string, () => Listed])[] = [
  ["the host", () => operationCatalogue() as Listed],
  ["the demo", () => demoCatalogue() as unknown as Listed],
];

describe.each(catalogues)("the operation catalogue of %s", (_name, make) => {
  test.each([
    [SessionsView.Compaction, [OPERATIONS["compaction.context"].id]],
    [SessionsView.Summaries, [OPERATIONS["summaries.session"].id, OPERATIONS["summaries.turn"].id, OPERATIONS["summaries.commit"].id]],
  ])("the %s view lists %j", (view, expected) => {
    const operations = scopesOf(view).flatMap((scope) => make().aspects.filter((aspect) => aspect.id === scope.aspect).flatMap((aspect) => aspect.operations.filter((one) => scope.operation === undefined || one.id === `${scope.aspect}.${scope.operation}`)));
    expect(operations.map((one) => one.id)).toEqual(expected);
  });

  test("the summaries aspect is titled Summaries", () => {
    expect(make().aspects.find((aspect) => aspect.id === OPERATIONS["summaries.session"].aspect)?.title).toBe("Summaries");
  });
});
