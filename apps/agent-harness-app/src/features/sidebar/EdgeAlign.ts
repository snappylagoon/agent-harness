// Pure (no UI import), so the table test can load it without a DOM.

/** The alignment of the tooltip of button `index` of `count` in a row: the edge buttons align to their outer edge so it never overflows. */
export const edgeAlign = (index: number, count: number): "start" | "center" | "end" => (index === 0 ? "start" : index === count - 1 ? "end" : "center");
