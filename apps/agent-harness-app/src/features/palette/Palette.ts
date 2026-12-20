import type { RouteDef } from "../../router/Router";


export type Place = { readonly id: string; readonly label: string; readonly path: string };

export const placesOf = (routes: readonly RouteDef[]): Place[] =>
  routes
    .flatMap((route) => (route.nav === undefined ? [] : [{ id: route.id, label: route.nav.label, path: route.path, order: route.nav.order }]))
    .sort((a, b) => a.order - b.order)
    .map(({ id, label, path }) => ({ id, label, path }));

export const sessionSearchText = (session: { readonly id: string; readonly title: string | null }): string => `${session.title ?? "Untitled session"} ${session.id}`;
