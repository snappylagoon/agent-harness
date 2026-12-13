import { expect } from "bun:test";

import { readSessionHistory, ReadScope } from "@agent-harness/sessions/services/SessionHistoryRead";
import { cosine } from "@agent-harness/sessions/search/Rank";
import { snippetAround } from "@agent-harness/sessions/search/Snippet";
import { queryTerms } from "@agent-harness/sessions/search/Terms";
import { StepRegistry } from "../../Gherkin";
import type { SearchAuditWorld } from "./SearchAuditSteps";

export const searchEdgeSteps = new StepRegistry<SearchAuditWorld>();
const steps = searchEdgeSteps;

const loneSurrogate = (text: string): boolean => {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) {
        return true;
      }
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
};

steps.step("the search has a notice containing {string}", (world: SearchAuditWorld, part: string) => {
  expect(world.history?.notice ?? "").toContain(part);
});

steps.step("the search has no notice", (world: SearchAuditWorld) => {
  expect(world.history?.notice).toBeUndefined();
});

steps.step("the cosine of vectors that are not comparable is never NaN", () => {
  expect(cosine([1, Number.NaN, 0], [1, 1, 0])).toBe(0);
  expect(cosine([1, Number.POSITIVE_INFINITY], [1, 1])).toBe(0);
  expect(cosine([1, 2, 3], [1, 2])).toBe(0);
  expect(cosine([], [])).toBe(0);
  expect(cosine([0, 0], [1, 1])).toBe(0);
  expect(cosine([1, 2], [1, 2])).toBeCloseTo(1);
});

steps.step("the words of {string} are {string}", (_world: SearchAuditWorld, text: string, words: string) => {
  expect(queryTerms(text).join(",")).toBe(words);
});

steps.step("a snippet cut at either side of an emoji holds no half of one", () => {
  const text = `${"\u{1F600}".repeat(120)}needle${"\u{1F600}".repeat(120)}`;
  for (const radius of [79, 80, 81, 1, 2, 3]) {
    const index = text.indexOf("needle");
    expect(loneSurrogate(snippetAround(text, index, 6, radius))).toBe(false);
  }
  expect(loneSurrogate(snippetAround(text, 0, 0, 81))).toBe(false);
});

steps.step(
  "{string} reads the first {int} characters of turn {int} of {string} of tenant {string}",
  async (world: SearchAuditWorld, person: string, chars: number, position: number, name: string, tenant: string) => {
    const seeded = world.seeded(name);
    const read = await readSessionHistory(world.env, {
      tenant,
      caller: world.caller(person),
      sessionId: seeded.session.id,
      turns: { from: position, to: position },
      scopes: [ReadScope.TurnEdges],
      maxChars: chars,
    });
    const texts = (read.turns[0]?.edges ?? []).flatMap((edge) => edge.parts.map((part) => String(part["text"] ?? "")));
    world.written = texts.join("|");
  },
);

steps.step("what was read holds no half of an emoji", (world: SearchAuditWorld) => {
  expect(world.written.length).toBeGreaterThan(0);
  expect(loneSurrogate(world.written)).toBe(false);
});
