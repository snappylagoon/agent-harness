import { afterEach, expect, test } from "bun:test";
import { cleanup, render, releaseDom, waitFor } from "./Dom";
import { AgentAvatar } from "@agent-harness/app/features/chat/AgentAvatar";
import { BlockBubble } from "@agent-harness/app/features/chat/MessageBubble";
import { Mark } from "@agent-harness/app/features/subagents/States";

releaseDom();
afterEach(cleanup);

test.each(Object.values(Mark))("agent role replaces the robot with one corner state: %s", async mark => {
  const { container } = render(<AgentAvatar agentRef="agent_builder" mark={mark} failed={mark === Mark.Cross} />);
  const avatar = container.querySelector('[data-slot="subagent-avatar"]')!;
  expect(avatar.querySelector('[data-slot="subagent-type"]')?.classList.contains("lucide-hammer")).toBe(true);
  expect(avatar.querySelectorAll("svg")).toHaveLength(2);
  expect(avatar.querySelector(".lucide-bot")).toBeNull();
  await waitFor(() => expect(avatar.querySelector('[data-slot="subagent-mark"]')).not.toBeNull());
});

test("agent output uses assistant Markdown inside its distinct bubble", async () => {
  const { container, getByRole } = render(<BlockBubble text={"## Result\n\n**Passed**\n\n| File | Result |\n| --- | --- |\n| app.ts | OK |\n\n```text\nhello\n```"} meta={[]} />);
  expect(getByRole("heading", { name: "Result", level: 2 })).toBeTruthy();
  expect(getByRole("table").textContent).toContain("app.ts");
  expect(container.querySelector("strong")?.textContent).toBe("Passed");
  await waitFor(() => expect(container.querySelector(".cm-editor")?.textContent).toContain("hello"));
  expect(container.querySelector('[data-slot="bubble"]')?.getAttribute("data-variant")).toBe("muted");
  expect(container.querySelector('[data-slot="bubble"]')?.getAttribute("data-side")).toBe("left");
});
