import { METHOD_SCOPES } from "../slots/Mirror.generated";


const OPEN_SCOPES: ReadonlySet<string> = new Set(["public", "*"]);

const camel = (segment: string): string => segment.replace(/_([a-z0-9])/g, (_, letter: string) => letter.toUpperCase());

type Tree = { [name: string]: Tree | ((...args: unknown[]) => unknown) };

export function scopedClient(client: unknown, scopes: readonly string[], plugin: string): Readonly<Record<string, unknown>> {
  const granted = new Set(scopes);
  const root: Tree = {};
  for (const [method, scope] of Object.entries(METHOD_SCOPES)) {
    const path = method.split(".").map(camel);
    let node = root;
    for (const segment of path.slice(0, -1)) {
      node = (node[segment] ??= {}) as Tree;
    }
    const leaf = path[path.length - 1]!;
    const name = `api.client.${path.join(".")}`;
    if (OPEN_SCOPES.has(scope) || granted.has(scope)) {
      node[leaf] = (...args: unknown[]) => {
        let target: unknown = client;
        for (const segment of path.slice(0, -1)) {
          target = (target as Record<string, unknown>)[segment];
        }
        return (target as Record<string, (...rest: unknown[]) => unknown>)[leaf]!(...args);
      };
    } else {
      let warned = false;
      node[leaf] = () => {
        const message = `${name} needs scope ${scope}; add it to requires.scope in ui.plugin.json`;
        if (!warned) {
          warned = true;
          console.warn(`UI plugin "${plugin}": ${message}`);
        }
        throw new Error(message);
      };
    }
  }
  const freeze = (node: Tree): void => {
    for (const value of Object.values(node)) {
      if (typeof value === "object") {
        freeze(value);
      }
    }
    Object.freeze(node);
  };
  freeze(root);
  return root;
}
