import { afterEach, expect, test } from "bun:test";
import { cleanup, quietActEnvironment, render, releaseDom, waitFor } from "./Dom";
import { AgentAvatar } from "@agent-harness/app/features/chat/AgentAvatar";
import { BlockBubble } from "@agent-harness/app/features/chat/MessageBubble";
import { Mark } from "@agent-harness/app/features/subagents/States";
import { StateBadge } from "@agent-harness/app/features/subagents/StateBadge";
import { DelegateState } from "@agent-harness/client-sdk";
import { SessionActivity } from "@agent-harness/protocol";

quietActEnvironment();
releaseDom();
afterEach(cleanup);

test.each(Object.values(Mark))("agent role replaces the robot with one corner state: %s", async mark => {
  const { container } = render(<AgentAvatar agentRef="agent_builder" mark={mark} />);
  const avatar = container.querySelector('[data-slot="subagent-avatar"]')!;
  expect(avatar.querySelector('[data-slot="subagent-type"]')?.classList.contains("lucide-hammer")).toBe(true);
  expect(avatar.querySelector(".lucide-bot")).toBeNull();
  await waitFor(() => expect(avatar.querySelector('[data-slot="subagent-mark"]')).not.toBeNull());
  if (mark === Mark.Spinner) {
    expect(avatar.querySelector('[data-slot="session-working"] [data-slot="activity-dots"]')).not.toBeNull();
  } else {
    expect(avatar.querySelectorAll("svg")).toHaveLength(2);
  }
});

test.each([
  [SessionActivity.Turn, "text-sky-700"],
  [SessionActivity.Background, "text-muted-foreground"],
] as const)("an active agent badge uses the session spinner with the %s tone", (activity, tone) => {
  const { container } = render(<StateBadge view={{ state: DelegateState.Working, cause: null }} activity={activity} />);
  const dots = container.querySelector('[data-slot="session-working"]')!;
  expect(dots.getAttribute("data-activity")).toBe(activity);
  expect(dots.className).toContain(tone);
  expect(dots.querySelector('[data-slot="activity-dots"]')).not.toBeNull();
  expect(dots.querySelector('[class*="motion-reduce:hidden"]')).not.toBeNull();
  expect(dots.querySelectorAll('.motion-reduce\\:inline-flex > span')).toHaveLength(3);
});

test("an active agent defaults to the blue turn tone before activity loads", () => {
  const { container } = render(<AgentAvatar agentRef="agent_builder" mark={Mark.Spinner} />);
  expect(container.querySelector('[data-slot="session-working"]')?.className).toContain("text-sky-700");
});

test("idle agent badges keep their terminal mark without a working indicator", () => {
  const { container } = render(<StateBadge view={{ state: DelegateState.Done, cause: null }} activity={undefined} />);
  expect(container.querySelector('[data-slot="session-working"]')).toBeNull();
  expect(container.querySelector('[data-slot="subagent-state"]')?.textContent).toContain("Done");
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
