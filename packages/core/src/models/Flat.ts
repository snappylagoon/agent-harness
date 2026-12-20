
export type FlatRow = Record<string, unknown>;

export type FlatCatalogue = {
  readonly labs: readonly FlatRow[];
  readonly models: readonly FlatRow[];
  readonly providers: readonly FlatRow[];
  readonly links: readonly FlatRow[];
};

export type FlatList = keyof FlatCatalogue;

export const FLAT_LISTS: readonly FlatList[] = ["labs", "models", "providers", "links"];

export type PatchedFields = Readonly<Record<FlatList, ReadonlyMap<string, ReadonlySet<string>>>>;
export type HiddenIds = Readonly<Record<FlatList, readonly string[]>>;

export type MergedLayer = {
  readonly catalogue: FlatCatalogue;
  readonly patched: PatchedFields;
  readonly hidden: HiddenIds;
  readonly orphans: readonly string[];
};

export const EMPTY_PATCHED: PatchedFields = { labs: new Map(), models: new Map(), providers: new Map(), links: new Map() };
export const EMPTY_HIDDEN: HiddenIds = { labs: [], models: [], providers: [], links: [] };

function isPlain(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function rowsOf(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

export function normalise(labsRaw: unknown, providersRaw: unknown): FlatCatalogue {
  const labs: FlatRow[] = [];
  const models: FlatRow[] = [];
  const providers: FlatRow[] = [];
  const links: FlatRow[] = [];
  for (const lab of rowsOf(isPlain(labsRaw) ? labsRaw["labs"] : undefined)) {
    if (!isPlain(lab)) {
      continue;
    }
    const { models: cards, ...labRow } = lab;
    labs.push(labRow);
    for (const card of rowsOf(cards)) {
      if (isPlain(card)) {
        models.push({ ...card, id: `${String(lab["id"])}/${String(card["id"])}` });
      }
    }
  }
  for (const provider of rowsOf(isPlain(providersRaw) ? providersRaw["providers"] : undefined)) {
    if (!isPlain(provider)) {
      continue;
    }
    const { models: offerings, ...providerRow } = provider;
    providers.push(providerRow);
    for (const offering of rowsOf(offerings)) {
      if (!isPlain(offering)) {
        continue;
      }
      const { id, lab_model: model, ...rest } = offering;
      links.push({ id: `${String(provider["id"])}:${String(id)}`, ...(model === undefined ? {} : { model }), ...rest });
    }
  }
  return { labs, models, providers, links };
}

export function denormalise(flat: FlatCatalogue): { readonly labs: unknown; readonly providers: unknown } {
  const labs = flat.labs.map((lab) => {
    const id = String(lab["id"]);
    const models = flat.models
      .filter((card) => String(card["id"]).split("/", 1)[0] === id)
      .map((card) => ({ ...card, id: String(card["id"]).slice(id.length + 1) }));
    return { ...lab, models };
  });
  const providers = flat.providers.map((provider) => {
    const id = String(provider["id"]);
    const models = flat.links
      .filter((link) => String(link["id"]).startsWith(`${id}:`))
      .map((link) => {
        const { id: address, model, provider: _provider, ...rest } = link;
        return { id: String(address).slice(id.length + 1), ...(model === undefined ? {} : { lab_model: model }), ...rest };
      });
    return { ...provider, models };
  });
  return { labs: { labs }, providers: { providers } };
}

export function userRowsOf(raw: unknown, source: string): Record<FlatList, readonly FlatRow[]> {
  const rows: Record<FlatList, FlatRow[]> = { labs: [], models: [], providers: [], links: [] };
  if (raw === null || raw === undefined) {
    return rows;
  }
  if (!isPlain(raw)) {
    throw new Error(`${source}: the file must be a map with the lists labs, models, providers and links`);
  }
  for (const key of Object.keys(raw)) {
    if (!(FLAT_LISTS as readonly string[]).includes(key)) {
      throw new Error(`${source}: ${key}: unknown list (labs, models, providers and links are the lists)`);
    }
  }
  for (const name of FLAT_LISTS) {
    const value = raw[name];
    if (value === undefined || value === null) {
      continue;
    }
    if (!Array.isArray(value)) {
      throw new Error(`${source}: ${name}: must be a list of rows`);
    }
    const seen = new Set<string>();
    value.forEach((row, index) => {
      if (!isPlain(row) || typeof row["id"] !== "string" || row["id"] === "") {
        throw new Error(`${source}: ${name}[${index}]: a row is a map with a text id`);
      }
      if (seen.has(row["id"])) {
        throw new Error(`${source}: ${name}[${index}] (${row["id"]}): the id is listed twice`);
      }
      seen.add(row["id"]);
      rows[name].push(row);
    });
  }
  return rows;
}

function mergeValue(base: unknown, patch: unknown): unknown {
  if (!isPlain(base) || !isPlain(patch)) {
    return patch;
  }
  const merged: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) {
      delete merged[key];
    } else {
      merged[key] = mergeValue(base[key], value);
    }
  }
  return merged;
}

function patchRow(base: FlatRow, patch: FlatRow): { readonly row: FlatRow; readonly keys: ReadonlySet<string> } {
  const row: FlatRow = { ...base };
  const keys = new Set<string>();
  for (const [key, value] of Object.entries(patch)) {
    if (key === "id" || key === "hidden") {
      continue;
    }
    keys.add(key);
    if (value === null) {
      delete row[key];
    } else {
      row[key] = mergeValue(base[key], value);
    }
  }
  return { row, keys };
}

function withoutNulls(row: FlatRow): FlatRow {
  const { hidden: _hidden, ...rest } = row;
  return Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== null));
}

function isWholeRow(name: FlatList, row: FlatRow, providerIds: ReadonlySet<string>): boolean {
  switch (name) {
    case "labs":
    case "models":
      return typeof row["name"] === "string";
    case "providers":
      return typeof row["protocol"] === "string";
    case "links": {
      const provider = String(row["id"]).split(":", 1)[0] ?? "";
      return providerIds.has(provider) && (row["model"] !== undefined || row["overrides"] !== undefined);
    }
  }
}

export function mergeUserLayer(
  shipped: FlatCatalogue,
  user: Record<FlatList, readonly FlatRow[]>,
  source: string,
): MergedLayer {
  const merged: Record<FlatList, FlatRow[]> = { labs: [], models: [], providers: [], links: [] };
  const patched: Record<FlatList, Map<string, Set<string>>> = { labs: new Map(), models: new Map(), providers: new Map(), links: new Map() };
  const hidden: Record<FlatList, string[]> = { labs: [], models: [], providers: [], links: [] };
  const orphans: string[] = [];
  const providerIds = new Set([...shipped.providers.map((row) => String(row["id"])), ...user.providers.map((row) => String(row["id"]))]);
  for (const name of FLAT_LISTS) {
    const byId = new Map(user[name].map((row) => [String(row["id"]), row]));
    const shippedIds = new Set<string>();
    for (const base of shipped[name]) {
      const id = String(base["id"]);
      shippedIds.add(id);
      const patch = byId.get(id);
      if (patch === undefined) {
        merged[name].push(base);
      } else if (patch["hidden"] === true) {
        hidden[name].push(id);
      } else {
        const { row, keys } = patchRow(base, patch);
        merged[name].push(row);
        if (keys.size > 0) {
          patched[name].set(id, new Set(keys));
        }
      }
    }
    for (const [id, row] of byId) {
      if (shippedIds.has(id)) {
        continue;
      }
      if (row["hidden"] === true) {
        hidden[name].push(id);
        orphans.push(`${source}: ${name} '${id}' is hidden but no longer ships; kept`);
      } else if (isWholeRow(name, row, providerIds)) {
        merged[name].push(withoutNulls(row));
      } else {
        patched[name].set(id, new Set(Object.keys(row).filter((key) => key !== "id" && key !== "hidden")));
        orphans.push(`${source}: ${name} '${id}' patches a row that no longer ships; kept`);
      }
    }
  }
  const lostLabs = new Set(hidden.labs);
  const lostProviders = new Set(hidden.providers);
  const catalogue: FlatCatalogue = {
    labs: merged.labs,
    models: merged.models.filter((row) => !lostLabs.has(String(row["id"]).split("/", 1)[0] ?? "")),
    providers: merged.providers,
    links: merged.links.filter((row) => !lostProviders.has(String(row["id"]).split(":", 1)[0] ?? "")),
  };
  return { catalogue, patched, hidden, orphans };
}
