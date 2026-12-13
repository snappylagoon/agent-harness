/// <reference types="vite/client" />

/** Set by the `define` of vite.config.ts: the id of this build (`bundled` unless a build names one). */
declare const __APP_BUNDLE_VERSION__: string;

/** Stylesheets imported for their side effect (dockview, xterm, the dock theme): no exports. */
declare module "*.css";
