import { useState } from "react";

import { Input } from "@/components/ui/input";

import { FolderPickerPhase, type FolderPickerState, filterSharedFolders, folderBaseName, pickerItems, showPickerList } from "./FolderPickerState";

/** The folders that other projects share, to fill the path of the Add folder form with one click. */
export function SharedFolderList({ state, onPick }: { state: FolderPickerState; onPick: (path: string) => void }) {
  const [search, setSearch] = useState("");
  if (!showPickerList(state)) {
    return null;
  }
  const rows = filterSharedFolders(pickerItems(state), search);
  const picked = state.phase === FolderPickerPhase.Picked ? state.path : null;
  return (
    <section aria-label="Folders other projects share" className="mb-4 flex flex-col gap-2">
      <h3 className="text-sm font-medium">Folders other projects share</h3>
      <Input type="search" aria-label="Search shared folders" placeholder="Search by folder or project" value={search} onChange={(event) => setSearch(event.target.value)} />
      <ul className="flex max-h-40 flex-col gap-1 overflow-y-auto">
        {rows.map((item) => (
          <li key={item.path}>
            <button
              type="button"
              aria-label={`Use ${item.path}`}
              aria-pressed={picked === item.path}
              className="flex w-full flex-col rounded-md border px-2 py-1 text-left text-xs hover:bg-muted aria-pressed:border-primary"
              onClick={() => onPick(item.path)}
            >
              <span className="font-medium">{folderBaseName(item.path)}</span>
              <code className="font-mono break-all text-muted-foreground">{item.path}</code>
              <span className="text-muted-foreground">used by {item.projects.map((project) => project.name).join(", ")}</span>
            </button>
          </li>
        ))}
        {rows.length === 0 ? <li className="text-xs text-muted-foreground">No shared folder matches.</li> : null}
      </ul>
    </section>
  );
}
