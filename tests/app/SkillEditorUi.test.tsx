import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { AgentError } from "@agent-harness/client-sdk";
import type { AgentClient } from "@agent-harness/client-sdk";
import { METHODS, fromWire, toWire } from "@agent-harness/protocol";

import { cleanup, fireEvent, releaseDom, render, waitFor, within } from "./Dom";


releaseDom();

const SKILL_MD = "---\nname: old-skill\ndescription: Old description\nallowed-tools: [write_note]\nwhen_to_use: |\n  When the request needs it.\n---\n\nOld body.\n";

function connect(options: { readonly operator?: boolean } = {}) {
  const demo = createDemoBackend({ validate: true, ...(options.operator === false ? { operator: false } : {}) });
  const definition = METHODS["skills.put"];
  let refuse: string | null = null;
  // The rename field (previousName) lands in the protocol with the backend; send the call straight to the demo until then.
  const put = async (params: Parameters<AgentClient["skills"]["put"]>[0]): Promise<Awaited<ReturnType<AgentClient["skills"]["put"]>>> => {
    if (refuse !== null) {
      throw new AgentError({ code: "invalid_input", message: refuse });
    }
    const answer = await demo.dispatch({ method: "skills.put", params: toWire(definition.params, params) as Record<string, unknown> });
    if (typeof answer === "object" && answer !== null && (answer as { ok?: unknown }).ok === false) {
      const error = (answer as { error: { code: string; message: string; details?: Record<string, unknown> | null } }).error;
      throw new AgentError({ code: error.code, message: error.message, details: error.details ?? null });
    }
    return fromWire(definition.result, answer) as Awaited<ReturnType<AgentClient["skills"]["put"]>>;
  };
  const client = { ...demo.client, skills: { ...demo.client.skills, put } } as AgentClient;
  const connection: Connection = { mode: "demo", client, label: "Demo data (in memory)", dispose: () => demo.client.close() };
  return { demo, client, connection, refuse: (message: string | null) => { refuse = message; } };
}

async function seed(client: AgentClient, name: string, files: Record<string, string> = { "scripts/run.sh": "echo hi\n" }): Promise<void> {
  await client.skills.put({ name, skillMd: SKILL_MD.replace("old-skill", name), files });
}

async function openSkill(name: string, connection: Connection) {
  window.location.hash = `#/skills/${encodeURIComponent(name)}`;
  const view = render(<App connection={connection} />);
  const button = await waitFor(() => view.getByRole("button", { name: `Edit ${name}` }));
  return { view, edit: () => fireEvent.click(button) };
}

beforeEach(() => {
  window.location.hash = "";
});
afterEach(() => cleanup());

describe("the skill editor", () => {
  test("the form name and the SKILL.md front matter are one draft in both directions", async () => {
    const { client, connection } = connect();
    await seed(client, "old-skill");
    const ui = await openSkill("old-skill", connection);
    ui.edit();
    const name = await waitFor(() => ui.view.getByLabelText("Name") as HTMLInputElement);
    fireEvent.change(name, { target: { value: "new-skill" } });
    fireEvent.click(ui.view.getByRole("button", { name: "YAML" }));
    const raw = await waitFor(() => ui.view.getByLabelText("SKILL.md") as HTMLTextAreaElement);
    expect(raw.value).toContain("name: new-skill");
    expect(raw.value).toContain("description: Old description");
    expect(raw.value).toContain("allowed-tools: [write_note]");
    expect(raw.value).toContain("Old body.");
    fireEvent.change(raw, { target: { value: raw.value.replace("name: new-skill", "name: raw-name").replace("Old description", "Raw description") } });
    fireEvent.click(ui.view.getByRole("button", { name: "Form" }));
    expect((await waitFor(() => ui.view.getByLabelText("Name") as HTMLInputElement)).value).toBe("raw-name");
    expect((ui.view.getByLabelText("Description") as HTMLInputElement).value).toBe("Raw description");
  });


  test("typing instructions keeps trailing spaces, newlines and indentation in the controlled box", async () => {
    const { client, connection } = connect();
    await seed(client, "old-skill");
    const ui = await openSkill("old-skill", connection);
    ui.edit();
    await waitFor(() => ui.view.getByRole("textbox", { name: "Instructions" }));
    for (const value of ["First line", "First line  ", "First line  \n", "First line  \n\n", "First line  \n\n  indented", "First line  \n\n  - item "]) {
      fireEvent.change(ui.view.getByRole("textbox", { name: "Instructions" }), { target: { value } });
      expect((ui.view.getByRole("textbox", { name: "Instructions" }) as HTMLTextAreaElement).value).toBe(value);
    }
    fireEvent.click(ui.view.getByRole("button", { name: "YAML" }));
    const raw = await waitFor(() => ui.view.getByLabelText("SKILL.md") as HTMLTextAreaElement);
    expect(raw.value).toContain("First line  \n\n  - item ");
    expect(raw.value).toContain("allowed-tools: [write_note]");
  });

  test("saving a rename sends the new name with the original as previousName, moves the URL, refreshes the skill caches and keeps the other files", async () => {
    const { client, connection } = connect();
    await seed(client, "old-skill");
    const ui = await openSkill("old-skill", connection);
    ui.edit();
    fireEvent.change(await waitFor(() => ui.view.getByLabelText("Name")), { target: { value: "new-skill" } });
    fireEvent.change(ui.view.getByLabelText("Description"), { target: { value: "New description" } });
    fireEvent.click(ui.view.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(window.location.hash).toBe("#/skills/new-skill"));
    await waitFor(() => expect(ui.view.getByRole("region", { name: "Skill new-skill" })).toBeTruthy());
    await waitFor(() => expect(ui.view.container.textContent).toContain("New description"));
    const saved = (await client.skills.get({ name: "new-skill" })).skill;
    expect(saved.name).toBe("new-skill");
    expect(saved.description).toBe("New description");
    expect(saved.skillMd).toContain("name: new-skill");
    expect(saved.skillMd).toContain("allowed-tools: [write_note]");
    expect(saved.files).toEqual({ "scripts/run.sh": "echo hi\n" });
    const old = await client.skills.get({ name: "old-skill" }).then(() => null, (error: unknown) => error);
    expect(old).toBeInstanceOf(AgentError);
    const listed = (await client.skills.list({})).items.map((skill) => skill.name);
    expect(listed).toContain("new-skill");
    expect(listed).not.toContain("old-skill");
  });

  test("a draft with problems shows them and keeps Save off, and raw front matter that is not YAML cannot become the form", async () => {
    const { client, connection } = connect();
    await seed(client, "old-skill");
    const ui = await openSkill("old-skill", connection);
    ui.edit();
    const name = await waitFor(() => ui.view.getByLabelText("Name") as HTMLInputElement);
    fireEvent.change(name, { target: { value: "Bad_Name" } });
    const alert = await waitFor(() => ui.view.getByRole("alert", { name: "Problems in the skill" }));
    expect(alert.textContent).toContain("is not a skill name");
    expect((ui.view.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(ui.view.getByRole("button", { name: "YAML" }));
    const raw = await waitFor(() => ui.view.getByLabelText("SKILL.md") as HTMLTextAreaElement);
    fireEvent.change(raw, { target: { value: "---\nname: a\n  b: c\n---\nBody\n" } });
    fireEvent.click(ui.view.getByRole("button", { name: "Form" }));
    await waitFor(() => expect(ui.view.getByRole("alert", { name: "Problems in the skill" }).textContent).toContain("not valid YAML"));
    expect(ui.view.getByLabelText("SKILL.md")).toBeTruthy();
    expect((ui.view.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
  });

  test("a failed save shows the host's message and keeps the draft", async () => {
    const { client, connection, refuse } = connect();
    await seed(client, "old-skill");
    const ui = await openSkill("old-skill", connection);
    ui.edit();
    const description = await waitFor(() => ui.view.getByLabelText("Description") as HTMLInputElement);
    fireEvent.change(description, { target: { value: "Changed" } });
    refuse("The host refused this change.");
    fireEvent.click(ui.view.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(ui.view.container.textContent).toContain("The host refused this change."));
    expect((ui.view.getByLabelText("Description") as HTMLInputElement).value).toBe("Changed");
    expect((ui.view.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(false);
  });

  test("a shipped skill has no Edit button, even for an operator", async () => {
    const { connection } = connect();
    window.location.hash = "#/skills/house-style";
    const view = render(<App connection={connection} />);
    await waitFor(() => expect(view.container.querySelector("[data-slot=skill-viewer]")).not.toBeNull());
    expect(view.queryByRole("button", { name: /^Edit / })).toBeNull();
  });

  test("a skill of the person's own has no Edit button for a non-operator", async () => {
    const { client, connection } = connect();
    await seed(client, "my-skill");
    const readOnlyClient = {
      ...client,
      config: { ...client.config, doctor: async () => { throw new AgentError({ code: "forbidden_scope", message: "This needs the config:admin scope" }); } },
    } as AgentClient;
    window.location.hash = "#/skills/my-skill";
    const view = render(<App connection={{ ...connection, client: readOnlyClient }} />);
    await waitFor(() => expect(view.container.querySelector("[data-slot=skill-viewer]")).not.toBeNull());
    expect(view.queryByRole("button", { name: /^Edit / })).toBeNull();
  });
});
