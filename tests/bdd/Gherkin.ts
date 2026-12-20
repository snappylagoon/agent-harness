
import { AstBuilder, GherkinClassicTokenMatcher, Parser, compile } from "@cucumber/gherkin";
import { IdGenerator } from "@cucumber/messages";
import type { Pickle, PickleStep } from "@cucumber/messages";
import { CucumberExpression, ParameterTypeRegistry } from "@cucumber/cucumber-expressions";
import { describe, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

export type StepFunction<W> = (world: W, ...args: never[]) => unknown;

type Definition<W> = { readonly pattern: string; readonly expression: CucumberExpression; readonly run: StepFunction<W> };

export class StepRegistry<W> {
  private readonly definitions: Definition<W>[] = [];

  private readonly parameters = new ParameterTypeRegistry();

  step(pattern: string, run: StepFunction<W>): this {
    this.definitions.push({ pattern, expression: new CucumberExpression(pattern, this.parameters), run });
    return this;
  }

  use(other: StepRegistry<never> | StepRegistry<W>): this {
    this.definitions.push(...(other as StepRegistry<W>).definitions);
    return this;
  }

  find(text: string): { readonly run: StepFunction<W>; readonly args: unknown[] } {
    const found = this.definitions.flatMap((definition) => {
      const matched = definition.expression.match(text);
      return matched === null ? [] : [{ definition, args: matched.map((argument) => argument.getValue(null)) }];
    });
    if (found.length === 0) {
      throw new Error(`undefined step: ${JSON.stringify(text)}\n  add: registry.step(${JSON.stringify(text)}, (world) => { ... });`);
    }
    if (found.length > 1) {
      throw new Error(`ambiguous step: ${JSON.stringify(text)} matches ${found.map((one) => one.definition.pattern).join(" | ")}`);
    }
    const [one] = found;
    return { run: one!.definition.run, args: one!.args };
  }
}

export type RunOptions<W> = {
  readonly dir: string;
  readonly registry: StepRegistry<W>;
  readonly world: () => W;
  readonly after?: (world: W) => Promise<void> | void;
  readonly skip?: (tags: readonly string[]) => string | null;
  readonly timeoutMs: number;
};

export const SLOW_FACTOR = 4;

function featureFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? featureFiles(path) : path.endsWith(".feature") ? [path] : [];
  });
}

function argumentOf(step: PickleStep): unknown[] {
  if (step.argument?.docString !== undefined) {
    return [step.argument.docString.content];
  }
  if (step.argument?.dataTable !== undefined) {
    return [step.argument.dataTable.rows.map((row) => row.cells.map((cell) => cell.value))];
  }
  return [];
}

export function runFeatures<W>(options: RunOptions<W>): void {
  const filter = process.env["FILTER"] ? new RegExp(process.env["FILTER"], "i") : null;
  type Planned = { readonly feature: string; readonly pickle: Pickle; readonly name: string; readonly skip: string | null; readonly slow: boolean };
  const plan: Planned[] = [];
  for (const path of featureFiles(options.dir).sort()) {
    const parser = new Parser(new AstBuilder(IdGenerator.uuid()), new GherkinClassicTokenMatcher());
    const document = parser.parse(readFileSync(path, "utf8"));
    const feature = document.feature;
    if (feature === undefined) {
      continue;
    }
    for (const pickle of compile(document, path, IdGenerator.uuid())) {
      if (filter !== null && !filter.test(`${feature.name} ${pickle.name}`)) {
        continue;
      }
      plan.push({
        feature: feature.name,
        pickle,
        name: `Scenario: ${pickle.name}`,
        skip: options.skip?.(pickle.tags.map((tag) => tag.name)) ?? null,
        slow: pickle.tags.some((tag) => tag.name === "@slow"),
      });
    }
  }

  const toRun = plan.filter((item) => item.skip === null).length;
  const width = String(toRun).length;
  const counts = { done: 0, passed: 0, failed: 0 };
  const began = Date.now();
  const say = (line: string): void => void process.stderr.write(`${line}\n`);
  const clock = (): string => `${((Date.now() - began) / 1000).toFixed(0)}s`;
  if (toRun > 0) {
    say(`── ${toRun} scenarios to run (${plan.length - toRun} skipped) ──`);
  }

  const byFeature = new Map<string, Planned[]>();
  for (const item of plan) {
    byFeature.set(item.feature, [...(byFeature.get(item.feature) ?? []), item]);
  }
  for (const [featureName, items] of byFeature) {
    describe(`Feature: ${featureName}`, () => {
      for (const item of items) {
        if (item.skip !== null) {
          test.skip(`${item.name} [${item.skip}]`, () => undefined);
          continue;
        }
        test(
          item.name,
          async () => {
            const number = String(counts.done + 1).padStart(width);
            const label = `${featureName} > ${item.pickle.name}`;
            say(`[${number}/${toRun}] ▶ ${label}`);
            const started = Date.now();
            const world = options.world();
            let outcome = "ok";
            try {
              for (const step of item.pickle.steps) {
                const { run, args } = options.registry.find(step.text);
                try {
                  await (run as (world: W, ...rest: unknown[]) => unknown)(world, ...args, ...argumentOf(step));
                } catch (error) {
                  const message = error instanceof Error ? error.message : String(error);
                  outcome = `FAILED at: ${step.text}`;
                  throw new Error(`step failed: ${step.text}\n${message}`, { cause: error });
                }
              }
            } catch (error) {
              if (outcome === "ok") {
                outcome = `FAILED: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`;
              }
              throw error;
            } finally {
              counts.done += 1;
              if (outcome === "ok") {
                counts.passed += 1;
              } else {
                counts.failed += 1;
              }
              say(
                `[${String(counts.done).padStart(width)}/${toRun}] ${outcome === "ok" ? "✔" : "✘"} ${((Date.now() - started) / 1000).toFixed(1)}s` +
                  `  pass ${counts.passed}  fail ${counts.failed}  elapsed ${clock()}${outcome === "ok" ? "" : `  ${outcome}`}`,
              );
              await options.after?.(world);
            }
          },
          item.slow ? options.timeoutMs * SLOW_FACTOR : options.timeoutMs,
        );
      }
    });
  }
}
