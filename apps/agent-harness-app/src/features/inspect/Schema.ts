
export type SchemaRow = {
  readonly name: string;
  readonly type: string;
  readonly required: boolean;
  readonly description: string;
  readonly defaultValue: string | null;
  readonly choices: readonly string[];
};

const record = (value: unknown): Record<string, unknown> | null => (value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);

export function typeLabel(schema: unknown): string {
  const node = record(schema);
  if (node === null) {
    return "any";
  }
  const alternatives = [node["anyOf"], node["oneOf"]].find((list) => Array.isArray(list)) as unknown[] | undefined;
  if (alternatives !== undefined) {
    return [...new Set(alternatives.map(typeLabel))].join(" | ");
  }
  if ("const" in node) {
    return `constant ${JSON.stringify(node["const"])}`;
  }
  const type = node["type"];
  if (Array.isArray(type)) {
    return type.map(String).join(" | ");
  }
  if (type === "array") {
    return node["items"] === undefined ? "array" : `array of ${typeLabel(node["items"])}`;
  }
  if (typeof type === "string") {
    return type;
  }
  return record(node["properties"]) === null ? "any" : "object";
}

const asText = (value: unknown): string => (typeof value === "string" ? JSON.stringify(value) : JSON.stringify(value) ?? String(value));

export function schemaRows(schema: unknown): readonly SchemaRow[] {
  const node = record(schema);
  const properties = record(node?.["properties"]);
  if (node === null || properties === null) {
    return [];
  }
  const required = new Set(Array.isArray(node["required"]) ? node["required"].map(String) : []);
  return Object.entries(properties).map(([name, one]) => {
    const prop = record(one);
    return {
      name,
      type: typeLabel(one),
      required: required.has(name),
      description: typeof prop?.["description"] === "string" ? prop["description"] : "",
      defaultValue: prop !== null && "default" in prop ? asText(prop["default"]) : null,
      choices: Array.isArray(prop?.["enum"]) ? (prop["enum"] as unknown[]).map((choice) => String(choice)) : [],
    };
  });
}

export function schemaNote(schema: unknown): string | null {
  const node = record(schema);
  if (node === null || Object.keys(node).length === 0) {
    return "It takes nothing.";
  }
  if (schemaRows(schema).length > 0) {
    return null;
  }
  return record(node["properties"]) !== null ? "It takes nothing." : `A value of type ${typeLabel(schema)}.`;
}
