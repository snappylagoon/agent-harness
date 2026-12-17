import type { ComponentProps } from "react";

import { PathKind, fileIconFor } from "./KindIcons";

/** The icon of a file or folder in a row, chip or pill: what `fileIconFor` picks, drawn with the props of the place (size, colour, aria). */
export function FileKindIcon({ path, kind = PathKind.File, open = false, ...props }: { readonly path: string; readonly kind?: PathKind; readonly open?: boolean } & ComponentProps<"svg">) {
  const Icon = fileIconFor(path, kind, open);
  return <Icon {...props} />;
}
