// The data side of the allowed applications list in Settings > Computer (docs/COMPUTER.md): the list query and the put and delete mutations of the computer profiles.
// The pure part (search, order, the words of a row) is shared with the browser profiles list: a row is a name, a mode and a pattern count in both.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { notifyError } from "../../lib/Toast";

/** The computer profiles, host-wide (`computer_profiles.list`); `computer_profiles.changed` invalidates it. */
export function useComputerProfiles() {
  const client = useClient();
  return useQuery({ queryKey: keys.commands.computerProfiles, queryFn: async () => (await client.computerProfiles.list({})).items, retry: false });
}

/** Writes one profile (`computer_profiles.put`) and makes the list stale; the caller handles the refusal. */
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

/** Deletes one profile (`computer_profiles.delete`); `onDone` runs on success and on failure, a failure also toasts. */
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
