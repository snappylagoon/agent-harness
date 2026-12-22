export function toolData<T = Record<string, unknown>>(output: string): T {
  const at = output.indexOf("\n\n");
  return Bun.YAML.parse(at < 0 ? output : output.slice(at + 2)) as T;
}
