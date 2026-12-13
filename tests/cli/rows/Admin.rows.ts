import type { Row } from "./Row";

const drained = { claimed: 4, embedded: 3, failed: 1, givenUp: 0, calls: 2, vectors: 3, skipped: 0, resolved: 0 };

const hostDrained = { draining: true, turnsEnded: 2, turnsWaiting: 0, turnsCancelled: 1, delegatesCancelled: 0, jobsCancelled: 0, turnsRunning: 0, timedOut: true, restarting: true, errors: [] };

export const ROWS: readonly Row[] = [
  { name: "admin drain", argv: ["admin", "drain"], script: { "admin.drain": drained }, method: "admin.drain", params: {}, human: ["claimed", "embedded", "3"], json: { embedded: 3 } },
  { name: "admin files collect", argv: ["admin", "files", "collect", "--limit", "50"], script: { "admin.files.collect": { examined: 7, released: 5, kept: 2, rowsPurged: 5, failed: 0 } }, method: "admin.files.collect", params: { limit: 50 }, human: ["examined", "released", "5"], json: { released: 5 } },
  { name: "host drain", argv: ["host", "drain", "--timeout", "5", "--restart"], script: { "host.drain": hostDrained }, method: "host.drain", params: { timeout_seconds: 5, cancel_after_timeout: true, restart: true }, human: ["turns ended", "turns cancelled", "1"], json: { turnsCancelled: 1 } },
];
