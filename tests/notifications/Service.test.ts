import { describe, expect, test } from "bun:test";
import { NotificationKind } from "@agent-harness/agent";
import { EventType } from "@agent-harness/event-bus";
import { HookSound, selectedHookSound, SOUND_WHEN_FOCUSED_CHANNEL } from "@agent-harness/protocol/NotificationKinds";
import { defaultPreferences, NoticeDecision, type NoticeDecisionRecord, NotificationService, memoryPreferences, normalizePreferences, type RecipientContext, repositoryPreferences } from "@agent-harness/notifications";
import { ended, issueEvent, published, RecordingChannel, setup, waiting } from "./Support";

describe("the decision of the notification service", () => {
  const second = (service: { presence: { set: (person: string, report: { clientId: string; visible: boolean; focusedSessionId: string | null }) => void } }) => service.presence.set("local", { clientId: "w1", visible: true, focusedSessionId: null });
  const cases: { name: string; expected: NoticeDecision; run: (s: ReturnType<typeof setup>) => Promise<void> }[] = [
    { name: "a new finished turn is delivered", expected: NoticeDecision.Delivered, run: async ({ service }) => { second(service); await service.handleEvent(ended("completed", "s1")); } },
    { name: "a focused session is skipped where its sound is not wanted while focused", expected: NoticeDecision.SkippedFocused, run: async ({ service }) => { await service.setPreferences({ [NotificationKind.TurnFinished]: { [SOUND_WHEN_FOCUSED_CHANNEL]: false } }); service.presence.set("local", { clientId: "w1", visible: true, focusedSessionId: "s1" }); await service.handleEvent(ended("completed", "s1")); } },
    { name: "a second finished turn inside the window is skipped with the sound off", expected: NoticeDecision.SkippedCoalesced, run: async ({ service }) => { await service.setPreferences({ [NotificationKind.TurnFinished]: { [HookSound.Default]: false } }); await service.handleEvent(ended("completed", "s1")); await service.handleEvent(ended("completed", "s2")); } },
    { name: "an unseen repeat is skipped with the sound off", expected: NoticeDecision.SkippedUnseenDuplicate, run: async ({ service }) => { await service.setPreferences({ [NotificationKind.ApprovalNeeded]: { [HookSound.Default]: false } }); await service.handleEvent(waiting("approval", "a1")); await service.handleEvent(waiting("approval", "a1")); } },
  ];
  test.each(cases)("$name", async ({ expected, run }) => {
    const seen: NoticeDecisionRecord[] = [];
    const world = setup({ onDecision: (record) => seen.push(record) });
    await run(world);
    expect(seen.at(-1)?.decision).toBe(expected);
  });

  test("a delivered record names the window chosen for the toast", async () => {
    const seen: NoticeDecisionRecord[] = [];
    const { service } = setup({ onDecision: (record) => seen.push(record) });
    second(service);
    await service.handleEvent(ended("completed", "s1"));
    expect(seen).toEqual([expect.objectContaining({ decision: NoticeDecision.Delivered, kind: NotificationKind.TurnFinished, sessionId: "s1", personId: "local", osClientId: "w1" })]);
  });

  test("a failing listener does not stop the notice", async () => {
    const { repository, service } = setup({ onDecision: () => { throw new Error("log is down"); } });
    await service.handleEvent(waiting("approval", "a1"));
    expect(repository.rows.size).toBe(1);
  });
});

describe("the notification service", () => {
  test.each([HookSound.Bell, HookSound.Custom])("%s can target one window with both the toast and inbox turned off", async (sound) => {
    const preferences = memoryPreferences({ [NotificationKind.QuestionWaiting]: { inbox: false, os: false, [sound]: true } });
    const { bus, repository, service } = setup({ preferences });
    service.presence.set("local", { clientId: "hidden", visible: false, focusedSessionId: null });
    service.presence.set("local", { clientId: "front", visible: true, focusedSessionId: null });
    await service.handleEvent(waiting("question", "q1"));
    expect(repository.rows.size).toBe(0);
    expect((await published(bus))[0]?.data).toMatchObject({ os_client_id: null, sound_client_id: "front", sound });
  });

  test("a consumer that fell below the floor reports the lost range", async () => {
    const { bus, repository, service } = setup();
    for (let i = 0; i < 5; i += 1) {
      await bus.publish({ type: "x.n", source: "host", subject: null, data: {} });
    }
    await bus.consumerStore.saveOffset("notifications", 1);
    bus.trimTo(4);
    const handle = await service.start();
    await handle.settled();
    await service.gapReported();
    await service.stop();
    expect([...repository.rows.values()].map((row) => [row.id, row.kind, row.sessionId, row.subject])).toEqual([["ntf_gap_notifications_2", NotificationKind.EventsLost, null, "2..3"]]);
    expect((await published(bus)).map((event) => event.type)).toEqual([EventType.NotificationCreated]);
    const again = await service.start();
    await again.settled();
    await service.stop();
    expect(repository.rows.size).toBe(1);
  });

  test("through the bus: one inbox row and one created event with ids only", async () => {
    const { bus, repository, service } = setup();
    service.presence.set("local", { clientId: "w1", visible: true, focusedSessionId: null });
    const handle = await service.start();
    await bus.publish({ type: EventType.TurnWaiting, source: "host", subject: "s1", data: { session_id: "s1", turn_id: "t1", reason: "approval", ask_id: "a1", text: "secret" } });
    await handle.settled();
    await service.stop();
    expect([...repository.rows.values()].map((row) => [row.kind, row.sessionId, row.subject])).toEqual([[NotificationKind.ApprovalNeeded, "s1", "a1"]]);
    const events = await published(bus);
    expect(events.map((event) => event.type)).toEqual([EventType.NotificationCreated]);
    const id = [...repository.rows.keys()][0];
    expect(events[0]?.subject).toBe(id);
    expect(events[0]?.data).toEqual({ notification_id: id, kind: NotificationKind.ApprovalNeeded, session_id: "s1", recipient_id: "local", os_client_id: "w1", sound: HookSound.Default, sound_client_id: "w1" });
  });

  test("a replayed event id creates and delivers nothing twice", async () => {
    const hook = new RecordingChannel();
    const { bus, repository, service } = setup({ channels: [hook] });
    const event = waiting("approval", "a1", "s1", "evX");
    await service.handleEvent(event);
    await service.handleEvent(event);
    expect(repository.rows.size).toBe(1);
    expect(hook.delivered).toHaveLength(1);
    expect(await published(bus)).toHaveLength(1);
  });

  test("a replay of an event that left no row (inbox off, webhook channel on) delivers once", async () => {
    const hook = new RecordingChannel();
    const preferences = memoryPreferences({ [NotificationKind.ApprovalNeeded]: { inbox: false, os: false } });
    const { service } = setup({ channels: [hook], preferences });
    for (const id of ["evA", "evA", "evB"]) {
      await service.handleEvent(waiting("approval", `a-${id}`, "s1", id));
    }
    expect(hook.delivered.map((n) => n.id)).toEqual(["ntf_evA", "ntf_evB"]);
  });

  test("a new service over the same store still finds the row of a handled event", async () => {
    const hook = new RecordingChannel();
    const first = setup({ channels: [hook] });
    await first.service.handleEvent(waiting("approval", "a1", "s1", "evR"));
    const again = new NotificationService({ bus: first.bus, repository: first.repository, channels: [hook] });
    await again.handleEvent(waiting("approval", "a1", "s1", "evR"));
    expect(first.repository.rows.size).toBe(1);
    expect(hook.delivered).toHaveLength(1);
  });

  test("an unseen (kind, subject) is not created again, a seen one is", async () => {
    const { repository, service } = setup();
    await service.handleEvent(waiting("approval", "a1"));
    await service.handleEvent(waiting("approval", "a1"));
    expect(repository.rows.size).toBe(1);
    await service.markSeen("local", null);
    await service.handleEvent(waiting("approval", "a1"));
    expect(repository.rows.size).toBe(2);
  });

  test("a burst of finished turns inside the window is one, outside it another; approvals are never coalesced", async () => {
    const { repository, service, clock } = setup();
    await service.handleEvent(ended("completed", "d1"));
    clock.ms += 1000;
    await service.handleEvent(ended("completed", "d2"));
    expect(repository.rows.size).toBe(1);
    clock.ms += 5000;
    await service.handleEvent(ended("completed", "d3"));
    expect(repository.rows.size).toBe(2);
    await service.handleEvent(waiting("approval", "a1"));
    await service.handleEvent(waiting("approval", "a2"));
    expect(repository.rows.size).toBe(4);
  });

  test("a client with that session focused suppresses it; another session does not", async () => {
    const { repository, service } = setup();
    service.presence.set("local", { clientId: "w1", visible: true, focusedSessionId: "s1" });
    await service.handleEvent(waiting("approval", "a1", "s1"));
    expect(repository.rows.size).toBe(0);
    await service.handleEvent(waiting("approval", "a2", "s2"));
    expect(repository.rows.size).toBe(1);
  });

  test.each([
    ["an unread notice of the session", "s1", 10_000],
    ["another session finishing just before", "s2", 1000],
  ])("a finished turn is still heard despite %s, with no second entry or toast", async (_name, earlier, gap) => {
    const { bus, repository, service, clock } = setup();
    service.presence.set("local", { clientId: "w1", visible: true, focusedSessionId: null });
    await service.handleEvent(ended("final_answer", earlier));
    clock.ms += gap;
    await service.handleEvent(ended("final_answer", "s1"));
    expect(repository.rows.size).toBe(1);
    expect((await published(bus))[1]?.data).toMatchObject({ os_client_id: null, sound: HookSound.Default, sound_client_id: "w1" });
  });

  test("a child completion neither sends a generic notice nor coalesces the lead's notice", async () => {
    const { bus, repository, service } = setup({ isSubagent: async (id) => id === "s1" });
    service.presence.set("local", { clientId: "w1", visible: true, focusedSessionId: null });
    await service.handleEvent(ended("final_answer", "s1"));
    expect(await published(bus)).toHaveLength(0);
    expect(repository.rows.size).toBe(0);
    await service.handleEvent(ended("final_answer", "lead"));
    expect(await published(bus)).toHaveLength(1);
  });

  test("sound_when_focused plays sound on the focused client while still suppressing inbox, webhook and OS toast", async () => {
    const hook = new RecordingChannel();
    const preferences = memoryPreferences({
      [NotificationKind.TurnFinished]: { [HookSound.Default]: true, [SOUND_WHEN_FOCUSED_CHANNEL]: true },
    });
    const { bus, repository, service } = setup({ channels: [hook], preferences });
    service.presence.set("local", { clientId: "other", visible: true, focusedSessionId: null });
    service.presence.set("local", { clientId: "focused", visible: true, focusedSessionId: "s1" });
    await service.handleEvent(ended("final_answer", "s1"));
    expect(repository.rows.size).toBe(0);
    expect(hook.delivered).toHaveLength(0);
    const events = await published(bus);
    expect(events).toHaveLength(1);
    expect(events[0]?.data).toMatchObject({
      kind: NotificationKind.TurnFinished,
      session_id: "s1",
      os_client_id: null,
      sound: HookSound.Default,
      sound_client_id: "focused",
    });
  });

  test("sound_when_focused emits nothing when the event's sound is off", async () => {
    const preferences = memoryPreferences({
      [NotificationKind.TurnFinished]: { [HookSound.Default]: false, [SOUND_WHEN_FOCUSED_CHANNEL]: true },
    });
    const { bus, repository, service } = setup({ preferences });
    service.presence.set("local", { clientId: "focused", visible: true, focusedSessionId: "s1" });
    await service.handleEvent(ended("final_answer", "s1"));
    expect(repository.rows.size).toBe(0);
    expect(await published(bus)).toHaveLength(0);
  });

  const preferenceCases = [
    ["a kind off everywhere", { [NotificationKind.ApprovalNeeded]: { inbox: false, os: false, webhook: false } }, 0, 0, null],
    ["inbox off for the kind", { [NotificationKind.ApprovalNeeded]: { inbox: false } }, 0, 1, "w1"],
    ["os off for the kind", { [NotificationKind.ApprovalNeeded]: { os: false } }, 1, 1, null],
    ["webhook off for the kind", { [NotificationKind.ApprovalNeeded]: { webhook: false } }, 1, 0, "w1"],
    ["another kind off changes nothing", { [NotificationKind.TurnFinished]: { inbox: false } }, 1, 1, "w1"],
  ] as const;
  test.each(preferenceCases)("preferences: %s", async (_name, stored, rows, hooks, osClient) => {
    const hook = new RecordingChannel();
    const { bus, repository, service } = setup({ channels: [hook], preferences: memoryPreferences(stored) });
    service.presence.set("local", { clientId: "w1", visible: true, focusedSessionId: null });
    await service.handleEvent(waiting("approval", "a1"));
    expect(repository.rows.size).toBe(rows);
    expect(hook.delivered).toHaveLength(hooks);
    const events = await published(bus);
    expect(events.length === 0 ? null : events[0]?.data["os_client_id"]).toBe(rows + hooks === 0 ? null : osClient);
  });

  test("preferences use channel defaults and ignore junk", () => {
    expect(normalizePreferences(null)).toEqual(defaultPreferences());
    expect(normalizePreferences({ turn_failed: { os: false, inbox: "no" }, nope: 1 }).turn_failed).toMatchObject({ inbox: true, os: false, webhook: true });
    expect(selectedHookSound(normalizePreferences({ question_waiting: { os: false } }).question_waiting)).toBe(HookSound.Off);
  });

  test.each([
    [undefined, HookSound.Default],
    [{ [HookSound.Chime]: true }, HookSound.Chime],
    [{ [HookSound.Chime]: false, [HookSound.Custom]: false }, HookSound.Off],
    [{ [HookSound.Custom]: false, [HookSound.Default]: true }, HookSound.Default],
    [{ [HookSound.Custom]: true }, HookSound.Custom],
  ] as const)("bundled sound respects saved choices %j", (row, sound) => {
    expect(selectedHookSound(normalizePreferences({ [NotificationKind.TurnFinished]: row })[NotificationKind.TurnFinished])).toBe(sound);
  });

  test("mark seen and dismiss put notification.seen on the bus once per row, ids only", async () => {
    const { bus, repository, service } = setup();
    await service.handleEvent(waiting("approval", "a1"));
    await service.handleEvent(waiting("question", "q1"));
    const [first, second] = [...repository.rows.keys()];
    expect(await service.markSeen("local", [first as string])).toHaveLength(1);
    expect(await service.markSeen("local", [first as string])).toHaveLength(0);
    expect(await service.dismiss("local", second as string)).not.toBeNull();
    expect(await service.inbox.unseenCount("local")).toBe(0);
    const seen = (await published(bus)).filter((event) => event.type === EventType.NotificationSeen);
    expect(seen.map((event) => event.data)).toEqual([
      { notification_id: first, kind: NotificationKind.ApprovalNeeded, session_id: "s1", recipient_id: "local" },
      { notification_id: second, kind: NotificationKind.QuestionWaiting, session_id: "s1", recipient_id: "local" },
    ]);
  });

  describe("per person", () => {
    const ctx: RecipientContext = {
      ownerOf: async () => "alice",
      eligibleApproversOf: async () => ["alice", "bob"],
      issueOf: async () => ({ assigneeKind: "person", assigneeRef: "bob", createdBy: "alice" }),
    };
    const assigned = (id: string, actor = "alice") =>
      issueEvent(EventType.IssueAssigned, { issue_id: "i1", project_id: "p1", assignee_kind: "person", assignee_ref: "bob", actor_id: actor }, id);

    test("a created event per recipient carries recipient_id, one row, a recipient row each", async () => {
      const { bus, repository, service } = setup({ recipients: ctx });
      await service.handleEvent(waiting("approval", "a1"));
      expect(repository.rows.size).toBe(1);
      expect([...repository.recipients.values()][0]?.size).toBe(2);
      const events = await published(bus);
      expect(events.map((event) => event.data["recipient_id"])).toEqual(["alice", "bob"]);
      expect(events.every((event) => !("recipients" in event.data))).toBe(true);
    });

    test("marking seen clears only the caller's row", async () => {
      const { repository, service } = setup({ recipients: ctx });
      await service.handleEvent(waiting("approval", "a1"));
      expect(await service.markSeen("alice", null)).toHaveLength(1);
      expect(await service.inbox.unseenCount("alice")).toBe(0);
      expect(await service.inbox.unseenCount("bob")).toBe(1);
      expect(repository.rows.size).toBe(1);
    });

    test("a person's preferences do not change another's delivery", async () => {
      const { bus, repository, service } = setup({ recipients: ctx });
      await service.setPreferences({ [NotificationKind.ApprovalNeeded]: { inbox: false, os: false } }, "alice");
      await service.handleEvent(waiting("approval", "a1"));
      expect((await published(bus)).map((event) => event.data["recipient_id"])).toEqual(["bob"]);
      expect([...repository.recipients.values()][0]?.has("alice")).toBe(false);
    });

    test("a person with no stored rows reads the legacy setting, then their own", async () => {
      const repository = new (await import("./Support")).MemoryNotifications();
      const store = repositoryPreferences(repository, memoryPreferences({ turn_failed: { os: false } }));
      expect(normalizePreferences(await store.get("bob")).turn_failed.os).toBe(false);
      await store.set("bob", defaultPreferences());
      expect(normalizePreferences(await store.get("bob")).turn_failed.os).toBe(true);
      expect(normalizePreferences(await store.get("carol")).turn_failed.os).toBe(false);
    });

    test("issue.assigned notifies the assignee and not the actor", async () => {
      const { bus, repository, service } = setup({ recipients: ctx });
      await service.handleEvent(assigned("evI1", "bob"));
      expect(repository.rows.size).toBe(0);
      expect(await published(bus)).toHaveLength(0);
      await service.handleEvent(assigned("evI2", "alice"));
      const events = await published(bus);
      expect(events.map((event) => [event.data["kind"], event.data["recipient_id"], event.data["session_id"]])).toEqual([[NotificationKind.IssueAssigned, "bob", null]]);
      expect([...repository.rows.values()].map((row) => row.subject)).toEqual(["i1"]);
    });

    test("a replay creates no second row per person", async () => {
      const { bus, repository, service } = setup({ recipients: ctx });
      const event = waiting("approval", "a1", "s1", "evP");
      await service.handleEvent(event);
      await service.handleEvent(event);
      const again = new NotificationService({ bus, repository, recipients: ctx });
      await again.handleEvent(event);
      expect(repository.rows.size).toBe(1);
      expect([...repository.recipients.values()][0]?.size).toBe(2);
      expect(await published(bus)).toHaveLength(2);
    });

    test("os_client_id names a client of that person only", async () => {
      const { bus, service } = setup({ recipients: ctx });
      service.presence.set("bob", { clientId: "wb", visible: true, focusedSessionId: null });
      await service.handleEvent(waiting("approval", "a1"));
      expect((await published(bus)).map((event) => [event.data["recipient_id"], event.data["os_client_id"]])).toEqual([["alice", null], ["bob", "wb"]]);
    });

    test("another person looking at the session does not suppress this one", async () => {
      const { repository, service } = setup({ recipients: ctx });
      service.presence.set("alice", { clientId: "wa", visible: true, focusedSessionId: "s1" });
      await service.handleEvent(waiting("approval", "a1"));
      expect([...[...repository.recipients.values()][0]!.keys()]).toEqual(["bob"]);
    });
  });
});
