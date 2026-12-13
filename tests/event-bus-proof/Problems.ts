// The proof of docs/specs/EVENT_BUS_PLAN.md: for every review problem (section 1) and every done-when item (section 5), the test file and the exact
// title (as written in the source) of a test that covers it. Problems.test.ts checks that each file holds its title; docs/EVENT_BUS.md renders this list.

export type ProblemTest = { problem: number; file: string; test: string };
export type DoneWhenTest = { item: number; file: string; test: string };

const SDK = "tests/client-sdk/Resume.test.ts";
const WS = "tests/api/WatchWs.test.ts";
const BUS = "tests/api/WatchBus.test.ts";
const REFRESH = "tests/app/BusRefresh.test.ts";
const REST = "tests/app/BusRestUi.tsx";

export const PROBLEM_TESTS: ProblemTest[] = [
  { problem: 1, file: WS, test: "a socket dropped %s resumes: every event once, in order, one reconnected" },
  { problem: 1, file: SDK, test: "is called once per re-subscribe, never for the first, with the head the subscribe answered" },
  { problem: 1, file: BUS, test: "memory.watch: resuming after a cursor replays only the later change" },
  { problem: 2, file: SDK, test: "a gap is delivered even at a cursor already seen, and the next resume is after its head" },
  { problem: 2, file: WS, test: "a cursor below the retention floor is one gap, it survives a resume, and the stream goes on after the head" },
  { problem: 3, file: SDK, test: "an empty cursor does not move the resume point; a gap moves it to its head and never back" },
  { problem: 3, file: WS, test: "live: every event once, in order, with a positive cursor" },
  { problem: 4, file: REFRESH, test: "the first subscribe passes `after` the head, and a commit between the read and the subscribe is seen" },
  { problem: 5, file: BUS, test: "sessions.watch: a deleted session reaches a subscriber that never saw it, and `after` replays the missed events once, in order" },
  { problem: 5, file: BUS, test: "a turn that starts waiting is pushed live on approvals.watch as a `turn` raised event" },
  { problem: 5, file: WS, test: "its writes reach an events.subscribe of this API in order" },
  { problem: 6, file: BUS, test: "more than 200 sessions are all reported" },
  { problem: 6, file: SDK, test: "a slow consumer gets one gap instead of an unbounded backlog, and the stream goes on" },
  { problem: 6, file: WS, test: "a bounded queue becomes a gap and the newest event is not lost" },
  { problem: 7, file: REST, test: "the finished turn is shown as finished, not as running" },
  { problem: 8, file: REST, test: "a chat with sub-agents, at rest for many debounce periods, repeats no read the polls used to make" },
  { problem: 8, file: REFRESH, test: "a burst is one invalidation with the union of the keys" },
  { problem: 9, file: WS, test: "a server that closes the subscription as lagged is resumed after the cursor it names: nothing lost" },
  { problem: 9, file: "tests/event-bus/StoredBusProcess.test.ts", test: "events another process publishes reach a subscriber in order within two poll intervals" },
  { problem: 9, file: "tests/app/DemoBus.test.ts", test: "the stream ends with a transport error and a new subscribe with after=last loses nothing" },
];

export const DONE_WHEN_TESTS: DoneWhenTest[] = [
  { item: 2, file: WS, test: "a socket dropped %s resumes: every event once, in order, one reconnected" },
  { item: 2, file: WS, test: "a socket cut after the first event resumes to the same feed, once, with a positive cursor" },
  { item: 3, file: "tests/event-bus/StoredBusProcess.test.ts", test: "events another process publishes reach a subscriber in order within two poll intervals" },
  { item: 4, file: REST, test: "a chat with sub-agents, at rest for many debounce periods, repeats no read the polls used to make" },
  { item: 5, file: "tests/webhooks/Service.test.ts", test: "sends a signed delivery with the Standard Webhooks headers" },
  { item: 5, file: "tests/webhooks/Service.test.ts", test: "retries a failing endpoint on the schedule, then dead-letters and publishes delivery_failed" },
  { item: 5, file: "tests/webhooks/Service.test.ts", test: "refuses a private URL on create" },
  { item: 5, file: "tests/event-bus-proof/Item5InboundRefusals.test.ts", test: "item 5: $name is verified as $ok" },
  { item: 6, file: "tests/api/Notifications.test.ts", test: "a waiting approval is one inbox row and one notification.created naming the one visible client" },
  { item: 6, file: "tests/api/Notifications.test.ts", test: "a client with the chat focused: no row and no notice" },
  { item: 6, file: "tests/app/NotificationsUi.tsx", test: "the badge shows the unseen count and clears on a notification.seen of another client" },
  { item: 7, file: "tests/event-bus/StoredBus.test.ts", test: "two buses on one store run one consumer; the other takes over when the holder closes" },
  { item: 7, file: "tests/event-bus/StoredBus.test.ts", test: "a consumer that lost its lease cannot advance the offset" },
  { item: 7, file: WS, test: "a slow client and a dropped one see the same events in the same order" },
  { item: 7, file: WS, test: "the stream ends with access_lost and the socket closes with 4401" },
  { item: 7, file: "tests/event-bus-proof/Item7TwoApprovers.test.ts", test: "item 7: two clients answering one approval differently give one success and one already settled" },
  { item: 8, file: "tests/guards/NoNewDependency.test.ts", test: "every third-party dependency of every package.json is in the list recorded before the event bus work" },
];
