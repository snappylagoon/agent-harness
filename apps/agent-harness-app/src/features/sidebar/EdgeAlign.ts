
export const edgeAlign = (index: number, count: number): "start" | "center" | "end" => (index === 0 ? "start" : index === count - 1 ? "end" : "center");
