import { Terminal } from "@xterm/headless";


export type ScreenRead = {
  readonly rows: string[];
  readonly cursor: { readonly row: number; readonly col: number };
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
