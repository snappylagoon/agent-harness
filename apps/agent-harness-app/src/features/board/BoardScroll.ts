// The thin scrollbar of the board: about 6px, a rounded thumb, a clear track and no arrow buttons (the same look as `clamped-content.tsx`); one string for both axes.
// The vertical card lists and the horizontal columns strip use it, with `FadeScroll` for the feathered edges.
export const BOARD_THIN_SCROLLBAR =
  "[scrollbar-width:thin] [scrollbar-color:color-mix(in_oklab,var(--foreground)_35%,transparent)_transparent] [&::-webkit-scrollbar]:h-1.5 [&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-button]:hidden [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-border [&::-webkit-scrollbar-track]:bg-transparent";
