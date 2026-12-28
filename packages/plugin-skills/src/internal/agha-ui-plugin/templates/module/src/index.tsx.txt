import { Button, defineUiModule } from "@agent-harness/ui-sdk";
import { useState } from "react";

export default defineUiModule((api) => {
  function Hello() {
    const [count, setCount] = useState(0);
    return (
      <div className="p-3">
        <Button onClick={() => { setCount(count + 1); api.toast(`Hello ${count + 1}`); }}>Say hello ({count})</Button>
      </div>
    );
  }
  return Hello;
});
