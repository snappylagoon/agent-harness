import { useMutation, useQueryClient } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { LOADING, otherLoading } from "./Mcp";
import type { McpServer } from "./Mcp";

/** The toggle of how an MCP server's tools reach the model (docs/MCP.md, Loading): it shows the current setting and a click changes to the other one. */
export function LoadingToggle({ server }: { server: Pick<McpServer, "id" | "loading"> }) {
  const client = useClient();
  const queries = useQueryClient();
  const change = useMutation({
    mutationFn: () => client.mcp.servers.setLoading({ serverId: server.id, loading: otherLoading(server.loading) }),
    onSettled: () => queries.invalidateQueries({ queryKey: keys.mcp.servers }),
  });
  const next = LOADING[otherLoading(server.loading)].label;
  return (
    <Button type="button" size="xs" variant="outline" disabled={change.isPending} title={`${LOADING[server.loading].hint} Click for: ${next}.`} aria-label={`${server.id}: ${LOADING[server.loading].label}. Change to ${next}`} data-slot="mcp-loading" data-loading={server.loading} onClick={() => change.mutate()}>
      {LOADING[server.loading].label}
    </Button>
  );
}
