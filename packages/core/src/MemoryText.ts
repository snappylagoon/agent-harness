export function normalStatement(statement: string): string {
  return statement
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word !== "")
    .join(" ");
}
