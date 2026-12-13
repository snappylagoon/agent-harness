import { useQuery } from "@tanstack/react-query";
import { FolderIcon } from "lucide-react";

import { InputGroupButton } from "@/components/ui/input-group";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { Tip } from "../sidebar/Tip";
import { ACCESS_LABEL, folderName } from "../settings/Folders";

// What the composer says of the folders the model's file tools can reach besides the session's own (docs/PLUGINS.md, "Folders you add"): one chip where the model
// selector was, with the folder's name (or how many), and each folder with its access in the tooltip. Nothing when none is given or the list cannot be read
// (a host with no list, a token that may not read it). A click opens the Folders modal over the chat.

export function FoldersChip({ onOpen }: { onOpen: () => void }) {
  const client = useClient();
  const list = useQuery({ queryKey: keys.workspaceFolders, queryFn: async () => (await client.workspace.folders.list({})).items, retry: false });
  const folders = list.data ?? [];
  if (folders.length === 0) {
    return null;
  }
  const text = folders.length === 1 ? folderName(folders[0]!.path) : `${folders.length} folders`;
  const tip = `The model can also reach: ${folders.map((folder) => `${folder.path} (${ACCESS_LABEL[folder.access].toLowerCase()})`).join("; ")}`;
  return (
    <Tip label={tip}>
      <InputGroupButton type="button" size="xs" aria-label={`Folders the model can reach: ${folders.map((folder) => folder.path).join(", ")}`} data-slot="folders-chip" onClick={onOpen}>
        <FolderIcon aria-hidden="true" />
        {text}
      </InputGroupButton>
    </Tip>
  );
}
