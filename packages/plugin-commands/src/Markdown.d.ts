// Markdown files are imported as text (Bun embeds them in a compiled program).
declare module "*.md" {
  const text: string;
  export default text;
}
