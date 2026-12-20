
export const DrainPhase = { Idle: "idle", Draining: "draining" } as const;
export type DrainPhase = (typeof DrainPhase)[keyof typeof DrainPhase];

export type Drain<T> = {
  readonly phase: () => DrainPhase;
  readonly push: (items: readonly T[]) => Promise<void>;
};

export function createDrain<T>(work: (item: T) => Promise<void>): Drain<T> {
  const waiting: T[] = [];
  let phase: DrainPhase = DrainPhase.Idle;
  let run: Promise<void> = Promise.resolve();

  const loop = async (): Promise<void> => {
    try {
      for (let item = waiting.shift(); item !== undefined; item = waiting.shift()) {
        await work(item);
      }
    } finally {
      phase = DrainPhase.Idle;
    }
  };

  return {
    phase: () => phase,
    push: (items) => {
      waiting.push(...items);
      if (phase === DrainPhase.Idle && waiting.length > 0) {
        phase = DrainPhase.Draining;
        run = loop();
      }
      return run;
    },
  };
}
