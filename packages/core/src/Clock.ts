
export interface IClock {
  now(): Date;
  sleep(seconds: number): Promise<void>;
  readonly timeZone?: string;
}

export function clockTimeZone(clock: IClock): string {
  return clock.timeZone ?? new Intl.DateTimeFormat().resolvedOptions().timeZone;
}

export type Clock = IClock;

export class SystemClock implements IClock {
  now(): Date {
    return new Date();
  }

  async sleep(seconds: number): Promise<void> {
    await new Promise<void>((resolve) => setTimeout(resolve, seconds * 1000));
  }
}

export class ManualClock implements IClock {
  readonly sleeps: number[] = [];

  private current: number;

  readonly timeZone: string;

  constructor(start?: Date, timeZone = "UTC") {
    this.current = (start ?? new Date(Date.UTC(2000, 0, 1))).getTime();
    this.timeZone = timeZone;
  }

  now(): Date {
    return new Date(this.current);
  }

  advance(seconds: number): void {
    this.current += seconds * 1000;
  }

  async sleep(seconds: number): Promise<void> {
    this.sleeps.push(seconds);
    this.advance(seconds);
  }
}

export const systemClock: IClock = new SystemClock();
