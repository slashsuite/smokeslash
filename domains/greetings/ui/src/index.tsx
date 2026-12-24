import { ListLayout, Text } from "@slashsuite/ui-react";
import { greet } from "@slashsuite/smokeslash-greetings";

export function GreetingPage() {
  return (
    <ListLayout title="SmokeSlash">
      <Text as="span">{greet("world")}</Text>
    </ListLayout>
  );
}
