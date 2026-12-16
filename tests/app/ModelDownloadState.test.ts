import { describe, expect, test } from "bun:test";
import {
  canCancelDownload, canDownload, canRemoveModel, canRetryDownload, initialModelDownload, isDownloading, ModelDownloadEventKind as K,
  ModelDownloadFailure as F, ModelDownloadPhase as P, reduceModelDownload, type ModelDownloadEvent, type ModelDownloadState,
} from "@agent-harness/app/features/dictation/ModelDownloadState";

const none: ModelDownloadState = { phase: P.NotDownloaded, attempt: 1 };
const loading = (percent = 40): ModelDownloadState => ({ phase: P.Downloading, attempt: 2, percent });
const ready: ModelDownloadState = { phase: P.Ready, attempt: 2 };
const failed: ModelDownloadState = { phase: P.Failed, attempt: 2, reason: F.Network };

describe("transitions", () => {
  test.each([
    ["initial+Download", initialModelDownload, { kind: K.Download }, { phase: P.Downloading, attempt: 1, percent: 0 }],
    ["NotDownloaded+Download", none, { kind: K.Download }, { phase: P.Downloading, attempt: 2, percent: 0 }],
    ["Downloading+Progress", loading(), { kind: K.Progress, attempt: 2, percent: 60 }, loading(60)],
    ["Downloading+Completed", loading(), { kind: K.Completed, attempt: 2 }, ready],
    ["Downloading+Failed", loading(), { kind: K.Failed, attempt: 2, reason: F.Network }, failed],
    ["Downloading+Cancel", loading(), { kind: K.Cancel }, { phase: P.NotDownloaded, attempt: 2 }],
    ["Failed+Retry", failed, { kind: K.Retry }, { phase: P.Downloading, attempt: 3, percent: 0 }],
    ["Ready+Remove", ready, { kind: K.Remove }, { phase: P.NotDownloaded, attempt: 2 }],
    ["Failed+Remove", failed, { kind: K.Remove }, { phase: P.NotDownloaded, attempt: 2 }],
  ] as [string, ModelDownloadState, ModelDownloadEvent, ModelDownloadState][])("%s", (_n, from, event, next) => {
    expect(reduceModelDownload(from, event)).toEqual(next);
  });
});

describe("unlisted pairs keep the same state object", () => {
  test.each([
    ["Ready+Download", ready, { kind: K.Download }],
    ["Downloading+Download", loading(), { kind: K.Download }],
    ["Failed+Download", failed, { kind: K.Download }],
    ["NotDownloaded+Retry", none, { kind: K.Retry }],
    ["Downloading+Retry", loading(), { kind: K.Retry }],
    ["Ready+Retry", ready, { kind: K.Retry }],
    ["Ready+Cancel", ready, { kind: K.Cancel }],
    ["NotDownloaded+Cancel", none, { kind: K.Cancel }],
    ["Downloading+Remove", loading(), { kind: K.Remove }],
    ["NotDownloaded+Remove", none, { kind: K.Remove }],
  ] as [string, ModelDownloadState, ModelDownloadEvent][])("%s", (_n, state, event) => {
    expect(reduceModelDownload(state, event)).toBe(state);
  });
});

describe("stale attempt events are ignored", () => {
  const late: ModelDownloadEvent[] = [
    { kind: K.Progress, attempt: 1, percent: 90 },
    { kind: K.Completed, attempt: 1 },
    { kind: K.Failed, attempt: 1, reason: F.Checksum },
  ];
  test.each([
    ["downloading, older attempt", loading()],
    ["not downloaded (after Cancel)", { phase: P.NotDownloaded, attempt: 2 } as ModelDownloadState],
    ["ready", ready],
    ["failed", failed],
  ])("%s", (_n, state) => {
    for (const event of late) expect(reduceModelDownload(state, event)).toBe(state);
  });

  test("a Progress of the cancelled attempt does not touch the next attempt", () => {
    let state = reduceModelDownload(loading(), { kind: K.Cancel });
    state = reduceModelDownload(state, { kind: K.Download });
    expect(reduceModelDownload(state, { kind: K.Progress, attempt: 2, percent: 50 })).toBe(state);
  });

  test.each([ready, failed, none])("matching-attempt Progress outside Downloading is ignored (%#)", (state) => {
    expect(reduceModelDownload(state, { kind: K.Progress, attempt: state.attempt, percent: 10 })).toBe(state);
  });
});

describe("percent", () => {
  test.each([
    [-5, 40], [0, 40], [30, 40], [40, 40], [55.5, 55.5], [100, 100], [250, 100], [Number.NaN, 40],
  ])("Progress %p from 40 gives %p", (percent, expected) => {
    const next = reduceModelDownload(loading(40), { kind: K.Progress, attempt: 2, percent });
    expect(next).toMatchObject({ phase: P.Downloading, percent: expected });
  });
});

test.each([
  ["not downloaded", none, [false, true, false, false, false]],
  ["downloading", loading(), [true, false, true, false, false]],
  ["ready", ready, [false, false, false, false, true]],
  ["failed", failed, [false, false, false, true, true]],
] as [string, ModelDownloadState, boolean[]][])("selectors for %s", (_n, state, flags) => {
  expect([isDownloading(state), canDownload(state), canCancelDownload(state), canRetryDownload(state), canRemoveModel(state)]).toEqual(flags);
});
