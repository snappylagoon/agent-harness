// Board thumb colors and shape; both axes use the shared --scrollbar-size.
// The vertical card lists and the horizontal columns strip use it, with `FadeScroll` for the feathered edges.
export const BOARD_THIN_SCROLLBAR =
  "[scrollbar-color:color-mix(in_oklab,var(--foreground)_35%,transparent)_transparent] [&::-webkit-scrollbar-button]:hidden [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-border [&::-webkit-scrollbar-track]:bg-transparent";
