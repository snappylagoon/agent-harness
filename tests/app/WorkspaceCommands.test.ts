import { describe, expect, test } from "bun:test";
import { EventType, MemoryBus } from "@agent-harness/event-bus";
import { createNavigationCommands, parseWorkspaceCommand } from "@agent-harness/app/features/navigation/Commands";
const command = { kind: "navigate", request_id: "one", path: "/chats", replace: false };
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
describe("app-local navigation commands", () => {
  test.each([{ ...command, kind: "session.created" }, { ...command, request_id: " " }, { ...command, path: "https://example.test" }, { ...command, path: "//example.test" }, { ...command, replace: undefined }])("rejects malformed command %#", (input) => expect(parseWorkspaceCommand(input)).toBeNull());
  test("live subscription validates and deduplicates IDs, never replays old intent and stops cleanly", async () => {
    const bus = new MemoryBus({ retention: { maxEvents: 64 } });
    const publish = (data: Record<string, unknown>) => bus.publish({ type: EventType.UiWorkspaceNavigationRequested, source: "app", subject: null, data });
    await publish({ ...command, request_id: "old" });
    const seen: string[] = [];
    const commands = createNavigationCommands((input) => seen.push(input.path), bus);
    await publish(command); await publish(command); await publish({ ...command, request_id: "bad", replace: 1 });
    await tick(); expect(seen).toEqual(["/chats"]);
    commands.stop(); await publish({ ...command, request_id: "late" }); await tick();
    expect(seen).toEqual(["/chats"]);
  });
});
