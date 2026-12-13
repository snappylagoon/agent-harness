/**
 * A small Gherkin runner on `bun:test`.
 *
 * Cucumber's own runner is not reliable under Bun, so this reads `.feature` files with the official parser
 * (`@cucumber/gherkin`: backgrounds, outlines, examples and tags are compiled exactly as Cucumber does) and matches steps
 * with Cucumber Expressions (`@cucumber/cucumber-expressions`). Each scenario, and each row of an outline's examples, is
 * one `test(...)`, so a failure names the scenario and the row, and `bun test --test-name-pattern` selects them.
 *
 * Steps are registered on a `StepRegistry`; a step is `(world, ...arguments) => void | Promise<void>`. A docstring or a
 * data table under a step arrives as the last argument (`string`, `string[][]`).
 */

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

  /** Define a step. Given, When and Then are one namespace, as in Cucumber. */
  step(pattern: string, run: StepFunction<W>): this {
    this.definitions.push({ pattern, expression: new CucumberExpression(pattern, this.parameters), run });
    return this;
  }

  /** Take over every step of `other` (a feature that builds on another feature's world). */
  use(other: StepRegistry<never> | StepRegistry<W>): this {
    this.definitions.push(...(other as StepRegistry<W>).definitions);
    return this;
  }

  /** The one definition that matches `text`, with its arguments; none or several is an error that says so. */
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
  /** A folder of `.feature` files, read recursively. */
  readonly dir: string;
  readonly registry: StepRegistry<W>;
  readonly world: () => W;
  /** Runs after every scenario, passed or failed (cleanup). */
  readonly after?: (world: W) => Promise<void> | void;
  /** A reason to skip a scenario, from its tags; `null` runs it. */
  readonly skip?: (tags: readonly string[]) => string | null;
  readonly timeoutMs: number;
};

/**
 * A scenario tagged `@slow` gets this many times the feature's timeout. Its time is mostly processes starting and sharing a
 * CPU (two real OS processes on one file), which stretches 3 to 6 times on a loaded machine: the timeout is a ceiling for
 * a hung scenario, not something the scenario asserts.
 */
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

/**
 * Register every scenario under `dir` as a test. `FILTER` (an environment variable, a regular expression) keeps the
 * scenarios whose `<feature> <scenario>` name matches, so one harness or one feature can be run alone.
 */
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

  // Progress, as it happens, on stderr: a scenario's start and its end with the running totals. `bun test` itself prints
  // a passed test only on a terminal, so this is what a redirected log shows while a long run is under way.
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
