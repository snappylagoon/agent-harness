import { Terminal } from "@xterm/headless";

/**
 * The screen of a terminal as a person sees it, for the agent's `terminal_read` in screen mode: every output chunk is fed to a headless
 * xterm (the same emulator family as the pane's `@xterm/xterm`), so a full-screen program (a pager, an editor, a progress UI) reads as rows.
 * One per terminal, resized with it, disposed when the terminal is closed.
 */

export type ScreenRead = {
  /** The visible rows, trailing blank rows dropped. */
  readonly rows: string[];
  readonly cursor: { readonly row: number; readonly col: number };
  /** A full-screen program is showing (the alternate buffer). */
  readonly alternate: boolean;
};

export class ScreenEmulator {
  private readonly term: Terminal;
  private disposed = false;

  constructor(cols: number, rows: number) {
    this.term = new Terminal({ cols, rows, scrollback: 1000, allowProposedApi: true });
  }

  write(data: Uint8Array): void {
    if (!this.disposed) {
      this.term.write(data);
    }
  }

  resize(cols: number, rows: number): void {
    if (!this.disposed) {
      this.term.resize(cols, rows);
    }
  }

  /** What is on the screen after everything written so far (the emulator parses writes asynchronously: an empty write with a callback is the flush). */
  async read(): Promise<ScreenRead> {
    if (this.disposed) {
      return { rows: [], cursor: { row: 0, col: 0 }, alternate: false };
    }
    await new Promise<void>((resolve) => this.term.write("", resolve));
    const buffer = this.term.buffer.active;
    const rows: string[] = [];
    for (let row = 0; row < this.term.rows; row++) {
      rows.push(buffer.getLine(buffer.baseY + row)?.translateToString(true) ?? "");
    }
    while (rows.length > 0 && rows[rows.length - 1] === "") {
      rows.pop();
    }
    return { rows, cursor: { row: buffer.cursorY, col: buffer.cursorX }, alternate: buffer.type === "alternate" };
  }

  dispose(): void {
    if (!this.disposed) {
      this.disposed = true;
      this.term.dispose();
    }
  }
}
