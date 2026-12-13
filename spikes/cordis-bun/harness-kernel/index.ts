// shared, never reloaded: its class identity must survive every plugin reload
export class Shared { readonly tag = "shared"; }
export const shared = new Shared();
