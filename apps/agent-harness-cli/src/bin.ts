#!/usr/bin/env bun
import { processIo } from "./Io";
import { EXIT } from "./Exit";
import { main } from "./Main";

// One program, two names (`agent-harness` and `agha`): Ctrl+C aborts the call in flight (a running turn is canceled); a second one exits.
let controller = new AbortController();
let pressed = 0;
let everPressed = false;
process.on("SIGINT", () => {
  pressed += 1;
  everPressed = true;
  if (pressed > 1) {
    process.exit(EXIT.interrupted);
  }
  controller.abort();
});
// `chat` re-arms after it canceled one turn: a new controller, and the count starts again
const interrupt = {
  get signal(): AbortSignal {
    return controller.signal;
  },
  rearm(): void {
    controller = new AbortController();
    pressed = 0;
  },
};

const code = await main(process.argv.slice(2), processIo(interrupt));
process.exit(everPressed && code === EXIT.failure ? EXIT.interrupted : code);
