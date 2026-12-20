import { KIND_SHAPES } from "../kinds/KindShapes";
import type { Shape } from "../kinds/KindShapes";

export type { Shape };

export const IMAGE_SHAPES: readonly Shape[] = [["rect", { x: "3", y: "3", width: "18", height: "18", rx: "2" }], ["circle", { cx: "9", cy: "9", r: "2" }], ["path", { d: "m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21" }]];

export { KIND_SHAPES };
