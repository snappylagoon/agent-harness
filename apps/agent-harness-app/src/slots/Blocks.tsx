import { useState } from "react";
import type { FormEvent, ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Markdown } from "../features/markdown/Markdown";
import { Link } from "../router/Router";
import { useManifestActions } from "./Actions";
import { LIMITS, UiKind, asText, bind, fieldOf, isAppPath } from "./Narrow";
import type { Bindings, Block, FormBlock, KeyValueBlock, LeafBlock, ListBlock, Source, StatBlock, TableBlock, TabsBlock } from "./Narrow";
import { useSource } from "./Source";

// The blocks of a manifest: what a panel or a screen is made of and what a tool renderer shows. Every string a manifest carries is text: it goes
// through React (escaped) or `Markdown` (no raw HTML), never `innerHTML`; bindings are substituted into text, never evaluated (docs/APP.md,
// "Untrusted text"). A block with a `source` shows what the host method answers (slots/Source.ts), mapped by field paths, capped by the limits.

/** What a sourced block shows while its data is not rows: loading, a failure, or nothing. */
function Notice({ state, message }: { state: "loading" | "error" | "empty"; message?: string }) {
  const text = state === "loading" ? "Loading…" : state === "empty" ? "Nothing to show." : `The data could not be read${message === undefined || message === "" ? "." : `: ${message}`}`;
  return (
    <p data-source-state={state} className="text-sm text-muted-foreground">
      {text}
    </p>
  );
}

/** A block's own rows when it has no source; else the source's rows (capped) or the state that stands in for them. */
function Sourced({ source, given, children }: { source: Source | null; given: Bindings; children: (rows: readonly unknown[]) => ReactNode }) {
  const state = useSource(source, given);
  if (source === null) {
    return <>{children([])}</>;
  }
  if (state.status !== "ready") {
    return <Notice state={state.status} {...(state.status === "error" ? { message: state.message } : {})} />;
  }
  return state.rows.length === 0 ? <Notice state="empty" /> : <>{children(state.rows.slice(0, LIMITS.rows))}</>;
}

const cell = (value: unknown): string => asText(value).slice(0, LIMITS.cell);

function KeyValue({ block, given }: { block: KeyValueBlock; given: Bindings }) {
  return (
    <section data-block="key_value" className="flex flex-col gap-1">
      {block.title === null ? null : <h3 className="text-sm font-medium">{bind(block.title, given)}</h3>}
      <Sourced source={block.source} given={given}>
        {(fetched) => {
          const rows =
            block.source === null
              ? block.rows.map((row) => ({ label: bind(row.label, given), value: bind(row.value, given) }))
              : fetched.map((item) => ({ label: cell(fieldOf(item, block.labelField ?? "name")), value: cell(fieldOf(item, block.valueField ?? "value")) }));
          return (
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
              {rows.map((row, index) => (
                <div key={index} className="contents">
                  <dt className="text-muted-foreground">{row.label}</dt>
                  <dd className="min-w-0 break-words">{row.value}</dd>
                </div>
              ))}
            </dl>
          );
        }}
      </Sourced>
    </section>
  );
}

function DataTable({ block, given }: { block: TableBlock; given: Bindings }) {
  return (
    <section data-block="table" className="flex flex-col gap-1">
      {block.title === null ? null : <h3 className="text-sm font-medium">{bind(block.title, given)}</h3>}
      <Sourced source={block.source} given={given}>
        {(fetched) => {
          const rows = block.source === null ? block.rows.map((row) => row.map((value) => bind(value, given))) : fetched.map((item) => block.fields.map((field) => cell(fieldOf(item, field))));
          return (
            <Table>
              <TableHeader>
                <TableRow>
                  {block.columns.map((column, index) => (
                    <TableHead key={index}>{bind(column, given)}</TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row, index) => (
                  <TableRow key={index}>
                    {row.map((value, at) => (
                      <TableCell key={at}>{value}</TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          );
        }}
      </Sourced>
    </section>
  );
}

const FIELD = (name: string): string => `ui-field-${name}`;

function Form({ block, given }: { block: FormBlock; given: Bindings }) {
  const { run, confirm } = useManifestActions(given);
  const [values, setValues] = useState<Readonly<Record<string, string>>>(() => Object.fromEntries(block.fields.map((field) => [field.name, field.type === "enum" ? (field.choices[0] ?? "") : field.type === "boolean" ? "false" : ""])));
  const missing = block.fields.some((field) => field.required && values[field.name] === "");
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (!missing) {
      run(block.submit.action, values);
    }
  };
  return (
    <form data-block="form" className="flex flex-col gap-3" onSubmit={submit}>
      {block.title === null ? null : <h3 className="text-sm font-medium">{bind(block.title, given)}</h3>}
      {block.fields.map((field) => (
        <div key={field.name} className="flex flex-col gap-1">
          <Label htmlFor={FIELD(field.name)}>{bind(field.label, given)}</Label>
          {field.type === "enum" ? (
            <NativeSelect id={FIELD(field.name)} value={values[field.name]} onChange={(event) => setValues({ ...values, [field.name]: event.target.value })}>
              {field.choices.map((choice) => (
                <NativeSelectOption key={choice} value={choice}>
                  {choice}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          ) : field.type === "boolean" ? (
            <input id={FIELD(field.name)} type="checkbox" className="size-4" checked={values[field.name] === "true"} onChange={(event) => setValues({ ...values, [field.name]: String(event.target.checked) })} />
          ) : (
            <Input id={FIELD(field.name)} type={field.type === "number" ? "number" : "text"} required={field.required} value={values[field.name]} onChange={(event) => setValues({ ...values, [field.name]: event.target.value })} />
          )}
        </div>
      ))}
      <Button type="submit" size="sm" className="self-start" disabled={missing}>
        {bind(block.submit.label, given)}
      </Button>
      {confirm}
    </form>
  );
}

type Item = { readonly title: string; readonly detail: string | null; readonly route: string | null };

function ListRow({ item }: { item: Item }) {
  const body = (
    <>
      <span className="font-medium">{item.title}</span>
      {item.detail === null || item.detail === "" ? null : <span className="text-muted-foreground"> {item.detail}</span>}
    </>
  );
  return (
    <li className="text-sm">
      {item.route !== null && isAppPath(item.route) ? (
        <Link to={item.route} className="underline underline-offset-2">
          {body}
        </Link>
      ) : (
        body
      )}
    </li>
  );
}

function ListView({ block, given }: { block: ListBlock; given: Bindings }) {
  return (
    <section data-block="list" className="flex flex-col gap-1">
      {block.title === null ? null : <h3 className="text-sm font-medium">{bind(block.title, given)}</h3>}
      <Sourced source={block.source} given={given}>
        {(fetched) => {
          const items: Item[] =
            block.source === null
              ? block.items.map((item) => ({ title: bind(item.title, given), detail: item.detail === null ? null : bind(item.detail, given), route: item.route === null ? null : bind(item.route, given) }))
              : fetched.map((item) => {
                  const route = block.routeField === null ? "" : cell(fieldOf(item, block.routeField));
                  return { title: cell(fieldOf(item, block.titleField ?? "title")), detail: block.detailField === null ? null : cell(fieldOf(item, block.detailField)), route: route === "" ? null : route };
                });
          return (
            <ul className="flex flex-col gap-1">
              {items.slice(0, LIMITS.items).map((item, index) => (
                <ListRow key={index} item={item} />
              ))}
            </ul>
          );
        }}
      </Sourced>
    </section>
  );
}

function StatView({ block, given }: { block: StatBlock; given: Bindings }) {
  const state = useSource(block.source, given);
  let shown = block.value === null ? "" : bind(block.value, given);
  if (block.source !== null) {
    if (state.status !== "ready") {
      shown = state.status === "loading" ? "…" : "–";
    } else {
      shown = block.reduce === "count" ? String(state.rows.length) : cell(fieldOf(state.rows[0], block.field ?? "value"));
    }
  }
  return (
    <div data-block="stat" data-source-state={block.source === null ? undefined : state.status} className="flex flex-col">
      <span className="text-xs text-muted-foreground">{bind(block.label, given)}</span>
      <span className="text-2xl font-semibold">{shown}</span>
    </div>
  );
}

/** One button per title, and the open one's content under them (a tabs block, and a screen laid out as tabs). */
export function TabStrip({ titles, children }: { titles: readonly string[]; children: readonly ReactNode[] }) {
  const [open, setOpen] = useState(0);
  return (
    <div data-block="tabs" className="flex flex-col gap-3">
      <div role="tablist" className="flex gap-1 border-b">
        {titles.map((title, index) => (
          <button
            key={index}
            type="button"
            role="tab"
            aria-selected={open === index}
            className={`px-3 py-1.5 text-sm ${open === index ? "border-b-2 border-foreground font-medium" : "text-muted-foreground"}`}
            onClick={() => setOpen(index)}
          >
            {title}
          </button>
        ))}
      </div>
      <div role="tabpanel">{children[open]}</div>
    </div>
  );
}

function TabsView({ block, given }: { block: TabsBlock; given: Bindings }) {
  return (
    <TabStrip titles={block.tabs.map((tab) => bind(tab.title, given))}>
      {block.tabs.map((tab, index) => (
        <PanelBody key={index} blocks={tab.blocks} given={given} />
      ))}
    </TabStrip>
  );
}

export function BlockView({ block, given }: { block: Block; given: Bindings }) {
  switch (block.kind) {
    case UiKind.KeyValue:
      return <KeyValue block={block} given={given} />;
    case UiKind.Table:
      return <DataTable block={block} given={given} />;
    case UiKind.Markdown:
      return (
        <div data-block="markdown">
          <Markdown>{bind(block.text, given)}</Markdown>
        </div>
      );
    case UiKind.Form:
      return <Form block={block} given={given} />;
    case UiKind.List:
      return <ListView block={block} given={given} />;
    case UiKind.Stat:
      return <StatView block={block} given={given} />;
    case UiKind.Tabs:
      return <TabsView block={block} given={given} />;
    default:
      return null;
  }
}

/** The blocks of a panel, one under the other. */
export function PanelBody({ blocks, given }: { blocks: readonly (Block | LeafBlock)[]; given: Bindings }) {
  return (
    <div className="flex flex-col gap-4">
      {blocks.map((block, index) => (
        <BlockView key={index} block={block} given={given} />
      ))}
    </div>
  );
}
