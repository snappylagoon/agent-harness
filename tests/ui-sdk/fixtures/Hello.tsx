import { Button, defineUiModule } from "@agent-harness/ui-sdk";
import { useState } from "react";

export default defineUiModule((api) => {
  const [count] = useState(0);
  return <Button onClick={() => api.toast("hi")}>Hello {count}</Button>;
});
