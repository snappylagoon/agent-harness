import { expect } from "bun:test";

import { chunkText } from "@agent-harness/core/Chunking";
import { StepRegistry } from "../../Gherkin";

/** The world of the chunking scenarios: the text last made and how it was chunked. */
export class ChunkingWorld {
  text = "";

  chunks: readonly { readonly text: string; readonly start: number; readonly end: number }[] = [];

  elapsedMs = 0;

  async dispose(): Promise<void> {}
}

export const chunkingSteps = new StepRegistry<ChunkingWorld>();
const steps = chunkingSteps;

steps.step("a text of {int} spaces between two words", (world: ChunkingWorld, count: number) => {
  world.text = `first${" ".repeat(count)}last`;
});

steps.step("a text of {int} characters with no boundary at all", (world: ChunkingWorld, count: number) => {
  world.text = "A".repeat(count);
});

steps.step("a text of {int} emoji", (world: ChunkingWorld, count: number) => {
  world.text = "\u{1F600}".repeat(count);
});

steps.step("a text of {int} short paragraphs with Windows line ends", (world: ChunkingWorld, count: number) => {
  world.text = "Some words here. More words follow.\r\n\r\n".repeat(count);
});

steps.step("the text is chunked for a window of {int} tokens", (world: ChunkingWorld, window: number) => {
  const started = performance.now();
  world.chunks = chunkText(world.text, { windowTokens: window }).chunks;
  world.elapsedMs = performance.now() - started;
});

steps.step("the chunking took less than {int} ms", (world: ChunkingWorld, ceiling: number) => {
  expect(world.elapsedMs).toBeLessThan(ceiling);
});

steps.step("the chunks hold every character of the text, and none splits a pair of code units", (world: ChunkingWorld) => {
  let reached = 0;
  for (const chunk of world.chunks) {
    // a chunk starts at or before where the last one ended (overlap), never after: nothing falls between
    expect(chunk.start).toBeLessThanOrEqual(reached);
    reached = Math.max(reached, chunk.end);
    const first = chunk.text.charCodeAt(0);
    const last = chunk.text.charCodeAt(chunk.text.length - 1);
    expect(first >= 0xdc00 && first <= 0xdfff).toBe(false);
    expect(last >= 0xd800 && last <= 0xdbff).toBe(false);
  }
  expect(reached).toBe(world.text.length);
});
