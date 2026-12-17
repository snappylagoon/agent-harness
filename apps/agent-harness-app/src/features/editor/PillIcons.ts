// The 24x24 outline shapes of the pill icons, shared by the editor pills (built with createElementNS) and the transcript chips (drawn as JSX).
import { PillIcon } from "./ReferenceTokens";

export type Shape = readonly [tag: string, attributes: Readonly<Record<string, string>>];

export const ICONS: Readonly<Record<PillIcon | "image", readonly Shape[]>> = {
  image: [["rect", { x: "3", y: "3", width: "18", height: "18", rx: "2" }], ["circle", { cx: "9", cy: "9", r: "2" }], ["path", { d: "m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21" }]],
  [PillIcon.Skill]: [["path", { d: "M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z" }]],
  [PillIcon.File]: [["path", { d: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" }], ["path", { d: "M14 2v6h6" }]],
  [PillIcon.Folder]: [["path", { d: "M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.7-.9l-.8-1.2A2 2 0 0 0 7.9 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2z" }]],
};
