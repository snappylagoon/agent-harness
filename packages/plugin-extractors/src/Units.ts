import type { FileUnitKind, IExtraction, IFileLimits, IFileUnit } from "@agent-harness/sessions/files/Extractor";

/**
 * Builds the units of one file under the caps: a block is opened with a label, lines are added, and a block that outgrows
 * `maxUnitChars` continues as a numbered unit (`section Intro (2)`). Reaching `maxUnits` or `maxChars` stops the output
 * (`truncated`, a warning naming the limit).
 */
export class UnitBuilder {
  private readonly units: IFileUnit[] = [];
  readonly warnings: string[] = [];
  private truncated = false;
  private chars = 0;
  private kind: FileUnitKind = "text";
  private label = "";
  private part = 1;
  private lines: string[] = [];
  private length = 0;

  constructor(
    private readonly limits: IFileLimits,
    private readonly extractor: { readonly name: string; readonly version: string },
  ) {}

  /** True once a cap has stopped the output: callers may stop reading. */
  get full(): boolean {
    return this.truncated;
  }

  /** Close the open block and start another one. */
  begin(kind: FileUnitKind, label: string): void {
    this.flush();
    this.kind = kind;
    this.label = label;
    this.part = 1;
  }

  /** Add a line (it may hold newlines) to the open block. */
  line(text: string): void {
    for (let rest = text; rest.length > 0 && !this.truncated; ) {
      const room = this.limits.maxUnitChars - this.length - (this.lines.length > 0 ? 1 : 0);
      if (rest.length <= room) {
        this.push(rest);
        return;
      }
      if (this.lines.length > 0 && (rest.length <= this.limits.maxUnitChars || room < 20)) {
        this.flush();
        this.part += 1;
        continue;
      }
      const cut = this.cutPoint(rest, Math.max(room, 1));
      this.push(rest.slice(0, cut));
      this.flush();
      this.part += 1;
      rest = rest.slice(cut).replace(/^\n/, "");
    }
  }

  warn(message: string): void {
    if (!this.warnings.includes(message)) {
      this.warnings.push(message);
    }
  }

  /** Close the open block and give the extraction. */
  finish(): IExtraction {
    this.flush();
    return { units: this.units, truncated: this.truncated, warnings: this.warnings, extractor: { name: this.extractor.name, version: this.extractor.version } };
  }

  private push(text: string): void {
    this.length += text.length + (this.lines.length > 0 ? 1 : 0);
    this.lines.push(text);
  }

  /** Where to cut a long text to fit `room`: at a line end or a space when there is one in the second half. */
  private cutPoint(text: string, room: number): number {
    const window = text.slice(0, room);
    const at = Math.max(window.lastIndexOf("\n"), window.lastIndexOf(" "));
    return at > room / 2 ? at + 1 : room;
  }

  private flush(): void {
    const text = this.lines.join("\n");
    this.lines = [];
    this.length = 0;
    if (this.truncated || text.trim() === "") {
      return;
    }
    if (this.units.length >= this.limits.maxUnits) {
      this.stop(`maxUnits ${this.limits.maxUnits} reached: later units dropped`);
      return;
    }
    const room = this.limits.maxChars - this.chars;
    const kept = text.length > room ? text.slice(0, room) : text;
    const label = this.part > 1 ? `${this.label} (${this.part})` : this.label;
    if (kept.length > 0) {
      this.units.push({ index: this.units.length, kind: this.kind, label, text: kept });
      this.chars += kept.length;
    }
    if (kept.length < text.length) {
      this.stop(`maxChars ${this.limits.maxChars} reached: text cut`);
    }
  }

  private stop(warning: string): void {
    this.truncated = true;
    this.warn(warning);
  }
}
