import { expect, test } from "bun:test";
import { INITIAL_VISUAL_VIEW, ViewEvent, visualView } from "@agent-harness/app/features/markdown/VisualView";
import { parseChartSpec } from "@agent-harness/app/features/markdown/ChartSpec";

test("zoom preserves the point under the pointer and clamps its range", () => {
  const zoomed = visualView(INITIAL_VISUAL_VIEW, { kind: ViewEvent.Zoom, factor: 2, x: 100, y: 50 });
  expect([zoomed.zoom, zoomed.x, zoomed.y]).toEqual([2, -100, -50]);
  expect(visualView(zoomed, { kind: ViewEvent.Zoom, factor: 100, x: 0, y: 0 }).zoom).toBe(8);
  expect(visualView(zoomed, { kind: ViewEvent.Zoom, factor: 0.001, x: 0, y: 0 }).zoom).toBe(0.1);
});
test("drag accepts only its owning pointer and reset cancels it", () => {
  const started = visualView(INITIAL_VISUAL_VIEW, { kind: ViewEvent.Start, id: 1, x: 10, y: 20 });
  expect(visualView(started, { kind: ViewEvent.Start, id: 2, x: 100, y: 100 })).toBe(started);
  expect(visualView(started, { kind: ViewEvent.End, id: 2 })).toBe(started);
  expect(visualView(started, { kind: ViewEvent.Move, id: 2, x: 100, y: 100 })).toBe(started);
  const moved = visualView(started, { kind: ViewEvent.Move, id: 1, x: 30, y: 50 });
  expect([moved.x, moved.y]).toEqual([20, 30]);
  const reset = visualView(moved, { kind: ViewEvent.Reset });
  expect(visualView(reset, { kind: ViewEvent.Move, id: 1, x: 100, y: 100 })).toBe(reset);
});
test.each(['null', '[]', '{"data":{"url":"https://example.com/data.json"}}', '{"mark":"image"}', '{"mark":{"type":"image"}}'])("invalid or external chart input is refused: %s", source => {
  expect(() => parseChartSpec(source)).toThrow();
});
test("inline chart data remains usable", () => {
  expect(parseChartSpec('{"data":{"values":[{"x":1}]},"mark":"bar"}')).toMatchObject({ mark: "bar" });
});
