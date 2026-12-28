import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  defineUiModule,
} from "@agent-harness/ui-sdk";
import { useState } from "react";

export default defineUiModule((api) => {
  function ExamplePanel() {
    const [greetings, setGreetings] = useState(0);
    return (
      <Card className="m-3">
        <CardHeader>
          <CardTitle>UI plugin example</CardTitle>
          <CardDescription>
            Host theme: <Badge>{api.theme.mode}</Badge>
          </CardDescription>
        </CardHeader>
        <CardContent className="flex items-center gap-2">
          <Button
            onClick={() => {
              const next = greetings + 1;
              setGreetings(next);
              api.toast(`Hello from the example (${next})`);
            }}
          >
            Say hello ({greetings})
          </Button>
        </CardContent>
      </Card>
    );
  }
  return ExamplePanel;
});
