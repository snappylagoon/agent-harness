import type { ComponentProps } from "react";

import { PathKind, fileIconFor } from "./KindIcons";

export function FileKindIcon({ path, kind = PathKind.File, open = false, ...props }: { readonly path: string; readonly kind?: PathKind; readonly open?: boolean } & ComponentProps<"svg">) {
  const Icon = fileIconFor(path, kind, open);
  return <Icon {...props} />;
}
