import { useMutation } from "@tanstack/react-query";
import { SearchIcon } from "lucide-react";
import { useState } from "react";

import { ProblemAlert } from "@/components/ProblemAlert";
import { Badge } from "@/components/ui/badge";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Item, ItemContent, ItemGroup, ItemHeader, ItemFooter } from "@/components/ui/item";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

import { useClient } from "../../client/ClientProvider";
import { CitationLink, SourceLink } from "../../features/files/Citation";
import { Markdown } from "../../features/markdown/Markdown";
import { HISTORY_SOURCES, FIELD_LABEL, MODES, MODE_HELP, SOURCE_LABEL, canSearch, fieldOf, hitTarget, historyParams, memoryParams, percent } from "../../features/search/Search";
import type { HistoryHit, HistorySource, Mode, SearchForm } from "../../features/search/Search";
import { messageOf } from "../../lib/Errors";
import { withQuery } from "../../lib/Hash";
import { pathFor } from "../../router/Router";
import { MEMORY_ROUTE } from "../memory/paths";
import { SESSION_ROUTE } from "../sessions/paths";
import { SearchMode } from "../../lib/Wire";

// Screen 5 (search half): history and memory search in the five modes. A hit card says what it cites: a turn of a session, or a file at a
// page, slide or sheet, each a link (the Sources pattern). Snippets are untrusted text and go through Markdown.

type Scope = "history" | "memory";

function HistoryCard({ hit }: { hit: HistoryHit }) {
  const target = hitTarget(hit);
  return (
    <Item variant="outline" data-kind={hit.kind} role="listitem">
      <ItemHeader>
        {target.kind === "file" ? (
          <CitationLink fileId={target.fileId} unitIndex={target.unitIndex} fileName={target.fileName} unitLabel={target.unitLabel} />
        ) : (
          <SourceLink to={pathFor(SESSION_ROUTE, { id: target.sessionId })}>{`Session ${target.sessionId}, ${target.label}`}</SourceLink>
        )}
        <span className="flex gap-1">
          <Badge variant="outline">{hit.kind.replace("_", " ")}</Badge>
          <Badge variant="outline">{percent(hit.relevance)}</Badge>
          {hit.semantic ? <Badge variant="outline">by meaning</Badge> : null}
        </span>
      </ItemHeader>
      <ItemContent className="min-w-0">
        <Markdown>{hit.snippet}</Markdown>
      </ItemContent>
      <ItemFooter>
        <code className="text-xs text-muted-foreground">{hit.path}</code>
      </ItemFooter>
    </Item>
  );
}

export function SearchScreen() {
  const client = useClient();
  const [scope, setScope] = useState<Scope>("history");
  const [form, setForm] = useState<SearchForm>({ mode: SearchMode.hybrid, text: "", sources: [...HISTORY_SOURCES], limit: 20 });

  const history = useMutation({ mutationFn: (current: SearchForm) => client.history.search(historyParams(current)) });
  const memory = useMutation({ mutationFn: (current: SearchForm) => client.memory.search(memoryParams(current)) });
  const active = scope === "history" ? history : memory;
  const field = fieldOf(form.mode);
  const run = (): void => {
    if (canSearch(form)) {
      (scope === "history" ? history : memory).mutate(form);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <header>
        <h2 className="text-lg font-semibold">Search</h2>
      </header>
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          run();
        }}
      >
        <div className="flex flex-wrap items-center gap-3">
          <ToggleGroup variant="outline" aria-label="Search in" value={[scope]} onValueChange={(next) => setScope((next[0] as Scope | undefined) ?? scope)}>
            <ToggleGroupItem value="history">History</ToggleGroupItem>
            <ToggleGroupItem value="memory">Memory</ToggleGroupItem>
          </ToggleGroup>
          <Tabs value={form.mode} onValueChange={(next) => setForm({ ...form, mode: next as Mode })}>
            <TabsList aria-label="Mode">
              {MODES.map((mode) => (
                <TabsTrigger key={mode} value={mode}>
                  {mode}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        </div>
        <p className="text-sm text-muted-foreground">{MODE_HELP[form.mode]}</p>
        <InputGroup>
          <InputGroupAddon>
            <SearchIcon />
          </InputGroupAddon>
          <InputGroupInput aria-label={FIELD_LABEL[field]} placeholder={FIELD_LABEL[field]} value={form.text} onChange={(event) => setForm({ ...form, text: event.target.value })} />
          <InputGroupAddon align="inline-end">
            <InputGroupButton type="submit" variant="default" disabled={!canSearch(form) || active.isPending}>
              Search
            </InputGroupButton>
          </InputGroupAddon>
        </InputGroup>
        {scope === "history" ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm text-muted-foreground">Look in</span>
            <ToggleGroup
              variant="outline"
              size="sm"
              multiple
              aria-label="Look in"
              value={[...form.sources]}
              onValueChange={(next) => setForm({ ...form, sources: next as HistorySource[] })}
            >
              {HISTORY_SOURCES.map((source) => (
                <ToggleGroupItem key={source} value={source}>
                  {SOURCE_LABEL[source]}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </div>
        ) : null}
      </form>

      {active.isError ? (
        <ProblemAlert message={messageOf(active.error)} />
      ) : null}
      {scope === "history" && history.data !== undefined ? (
        <section aria-label="Results" className="flex flex-col gap-2">
          {history.data.notice === undefined ? null : <p className="text-sm text-muted-foreground">{history.data.notice}</p>}
          {history.data.hits.length === 0 ? <p className="text-sm text-muted-foreground">No hit.</p> : <p className="text-sm text-muted-foreground">{history.data.hits.length} hits, mode {history.data.mode}{history.data.truncated ? ", more not shown" : ""}</p>}
          <ItemGroup className="gap-2">
            {history.data.hits.map((hit) => (
              <HistoryCard key={hit.path} hit={hit} />
            ))}
          </ItemGroup>
        </section>
      ) : null}
      {scope === "memory" && memory.data !== undefined ? (
        <section aria-label="Results" className="flex flex-col gap-2">
          {memory.data.notice === undefined ? null : <p className="text-sm text-muted-foreground">{memory.data.notice}</p>}
          {memory.data.hits.length === 0 ? <p className="text-sm text-muted-foreground">No fact matches.</p> : null}
          <ItemGroup className="gap-2">
            {memory.data.hits.map((hit) => (
              <Item key={hit.memory.id} variant="outline" data-kind="fact" role="listitem">
                <ItemHeader>
                  <SourceLink to={withQuery(MEMORY_ROUTE, { session: hit.memory.sessionId })}>{`Fact in session ${hit.memory.sessionId}`}</SourceLink>
                  <span className="flex gap-1">
                    <Badge variant="outline">{hit.memory.kind}</Badge>
                    <Badge variant="outline">{percent(hit.relevance)}</Badge>
                  </span>
                </ItemHeader>
                <ItemContent className="min-w-0">
                  <Markdown>{hit.memory.statement}</Markdown>
                </ItemContent>
              </Item>
            ))}
          </ItemGroup>
        </section>
      ) : null}
    </div>
  );
}
