
type Floor = { readonly family: string; readonly model: RegExp; readonly floor: number };

const FLOORS: readonly Floor[] = [
  { family: "nomic", model: /nomic-embed/i, floor: 0.42 },
  { family: "titan-v2", model: /titan-embed-text-v2/i, floor: 0.12 },
  { family: "cohere-v3", model: /cohere\.embed-(?:english|multilingual)-v3/i, floor: 0.34 },
  { family: "cohere-v4", model: /cohere\.embed-v4/i, floor: 0.15 },
];

export const DEFAULT_MEANING_FLOOR = 0.42;

export function meaningFloorOf(model: string | null | undefined): number {
  if (model === null || model === undefined) {
    return DEFAULT_MEANING_FLOOR;
  }
  return FLOORS.find((one) => one.model.test(model))?.floor ?? DEFAULT_MEANING_FLOOR;
}

export function floorFamilies(): readonly { readonly family: string; readonly floor: number }[] {
  return FLOORS.map(({ family, floor }) => ({ family, floor }));
}
