
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { notifyError } from "../../lib/Toast";

export function useComputerProfiles() {
  const client = useClient();
  return useQuery({ queryKey: keys.commands.computerProfiles, queryFn: async () => (await client.computerProfiles.list({})).items, retry: false });
}

export function usePutComputerProfile(onSaved: () => void, onRejected: (error: unknown) => void) {
  const client = useClient();
  const queries = useQueryClient();
  return useMutation({
    mutationFn: (input: Parameters<typeof client.computerProfiles.put>[0]) => client.computerProfiles.put(input),
    onSuccess: () => {
      onSaved();
      void queries.invalidateQueries({ queryKey: keys.commands.computerProfiles });
    },
    onError: onRejected,
  });
}

export function useDeleteComputerProfile(onDone: () => void) {
  const client = useClient();
  const queries = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => client.computerProfiles.delete({ profileId: id }),
    onSuccess: () => {
      onDone();
      void queries.invalidateQueries({ queryKey: keys.commands.computerProfiles });
    },
    onError: (error) => {
      onDone();
      notifyError(error);
    },
  });
}
