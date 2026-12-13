// The shipped example agents are imported as text (Bun embeds them in a compiled program).
declare module "*.agent.yaml" {
  const text: string;
  export default text;
}
