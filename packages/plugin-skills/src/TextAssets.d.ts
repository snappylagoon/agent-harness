// The internal skill templates are imported as text with Bun's `with { type: "text" }`.
// The `.tsx` template sources keep their logical `.tsx` name in `INTERNAL_SKILL_FILES`
// but live on disk with a `.txt` suffix so the standalone typecheck reads them as text
// instead of resolving them as TypeScript/JSX source.
declare module "*.txt" {
  const text: string;
  export default text;
}
