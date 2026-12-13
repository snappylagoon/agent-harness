import type { RouteDef } from "../../router/Router";

// What the command palette offers, as plain data: a place to go for each route that has a sidebar entry, in sidebar order. The actions
// (new session, toggle the theme) and the sessions come from the component, which knows the query and the theme.

export type Place = { readonly id: string; readonly label: string; readonly path: string };

export const placesOf = (routes: readonly RouteDef[]): Place[] =>
  routes
    .flatMap((route) => (route.nav === undefined ? [] : [{ id: route.id, label: route.nav.label, path: route.path, order: route.nav.order }]))
    .sort((a, b) => a.order - b.order)
    .map(({ id, label, path }) => ({ id, label, path }));

/** The text cmdk filters a session on: the title, then the id (so a pasted id finds it). */
export const sessionSearchText = (session: { readonly id: string; readonly title: string | null }): string => `${session.title ?? "Untitled session"} ${session.id}`;
