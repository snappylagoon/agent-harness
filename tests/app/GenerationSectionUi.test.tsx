import { afterEach, describe, expect, test } from "bun:test";

import { cleanup, fireEvent, releaseDom, render } from "./Dom";

import { GenerationSection } from "@agent-harness/app/features/settings/GenerationSection";
import type { Dict } from "@agent-harness/app/features/settings/TypeSettings";

releaseDom();
afterEach(cleanup);

function mount(draft: Dict, inherited: Dict = {}) {
  const edits: Dict[] = [];
  const reports: [string, string | null][] = [];
  const view = { ...inherited, ...draft };
  const ui = render(
    <GenerationSection draft={draft} view={view} inherited={inherited} edit={(next) => edits.push(next)} report={(name) => (error) => reports.push([name, error])} source={() => null} />,
  );
  const box = (label: string) => ui.getByLabelText(label) as HTMLInputElement | HTMLTextAreaElement;
  return { ui, edits, reports, box };
}

describe("the Generation section", () => {
  test("shows the six knobs", () => {
    const { box } = mount({});
    for (const label of ["Max output tokens", "Temperature", "Top P", "Stop sequences", "Seed", "Reasoning budget (tokens)"]) {
      expect(box(label)).toBeTruthy();
    }
  });

  test("a value typed in a box is written to its key of the layer", () => {
    const { edits, box } = mount({});
    fireEvent.change(box("Temperature"), { target: { value: "0.4" } });
    expect(edits.at(-1)).toEqual({ agent: { generation: { text: { temperature: 0.4 } } } });
  });

  test("a stop sequence per line is written as a list, and clearing the box takes the key out", () => {
    const { edits, box } = mount({ agent: { generation: { text: { stopSequences: ["END"] } } } });
    expect((box("Stop sequences") as HTMLTextAreaElement).value).toBe("END");
    fireEvent.change(box("Stop sequences"), { target: { value: "END\n###" } });
    expect(edits.at(-1)).toEqual({ agent: { generation: { text: { stopSequences: ["END", "###"] } } } });
    fireEvent.change(box("Stop sequences"), { target: { value: "" } });
    expect(edits.at(-1)).toEqual({});
  });

  test("a value out of range shows its reason, blocks the save and writes nothing", () => {
    const { ui, edits, reports, box } = mount({});
    fireEvent.change(box("Temperature"), { target: { value: "2" } });
    expect(edits).toHaveLength(0);
    expect(reports.at(-1)).toEqual(["temperature", "Temperature must be from 0 to 1."]);
    expect(ui.getByText("Temperature must be from 0 to 1.")).toBeTruthy();
  });

  test("the layer above is shown as the placeholder while this layer sets nothing", () => {
    const { box } = mount({}, { agent: { generation: { text: { maxOutputTokens: 2048 } } } });
    expect(box("Max output tokens").placeholder).toBe("2048");
    expect(box("Max output tokens").value).toBe("");
  });

  test("a reasoning budget at or above the reply cap is reported as a problem of the form", () => {
    const { reports } = mount({ agent: { generation: { text: { reasoningBudgetTokens: 5000, maxOutputTokens: 4096 } } } });
    expect(reports.at(-1)).toEqual(["generation.reasoningBudget", "The reasoning budget must be below the max output tokens."]);
  });
});
