// Throwaway: heartbeat child; self-exits after 40 s so it can never leak.
import { appendFileSync } from "node:fs";
const log = process.argv[2]!;
const end = Date.now() + 40_000;
const t = setInterval(() => { appendFileSync(log, `${Date.now()}\n`); if (Date.now() > end) process.exit(0); }, 500);
