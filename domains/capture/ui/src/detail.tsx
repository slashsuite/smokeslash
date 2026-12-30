import { Button, Drawer, KeyValue, KeyValueList, Stack, Text } from "@slashsuite/ui-react";
import { useEffect, useRef, useState } from "react";
import { original, type Listing, type Query } from "./inspection";

export type Post = (query: Query | { action: "login" | "logout" }) => Promise<Response>;

type Props = {
  row: Listing["records"][number];
  version: string;
  post: Post;
  close: () => void;
  invalidate: (status: number) => void;
};

export function Detail({ row, version, post, close, invalidate }: Props) {
  const [shown, show] = useState<{ index: number; value?: string }>();
  const serial = useRef(0);
  useEffect(
    () => () => {
      serial.current++;
    },
    [],
  );
  async function reveal(index: number) {
    const current = ++serial.current;
    show({ index });
    try {
      const response = await post({ action: "reveal", version, id: row.id, index });
      if (!response.ok) {
        if (current === serial.current) invalidate(response.status);
        return;
      }
      const { value } = original.parse(await response.json());
      if (current === serial.current) show({ index, value });
    } catch {
      if (current === serial.current) invalidate(500);
    }
  }

  return (
    <Drawer title="Capture details" onClose={close}>
      <Stack>
        <KeyValueList align="start">
          <KeyValue label="Capture ID">
            <Text mono breakWords>
              {row.id}
            </Text>
          </KeyValue>
          <KeyValue label="Provider">{row.provider}</KeyValue>
          <KeyValue label="Operation">{row.operation}</KeyValue>
          <KeyValue label="Time">{new Date(row.at).toISOString()}</KeyValue>
          <KeyValue label="Attempt">{row.attempt}</KeyValue>
          <KeyValue label="Outcome">{row.outcome}</KeyValue>
          <KeyValue label="Recipients">{row.recipients}</KeyValue>
          <KeyValue label="Attachments">{row.attachments}</KeyValue>
        </KeyValueList>
        {row.markers.length === 0 && <Text>No link markers</Text>}
        {row.markers.map((index) => (
          <Button
            key={index}
            variant="outline"
            busy={shown?.index === index && !shown.value}
            onClick={() => void reveal(index)}
          >
            Reveal [link:{index}]
          </Button>
        ))}
        {shown?.value && (
          <Stack>
            <Text breakWords mono>
              <bdi>{shown.value}</bdi>
            </Text>
            <Button variant="ghost" onClick={() => show(undefined)}>
              Hide link
            </Button>
          </Stack>
        )}
      </Stack>
    </Drawer>
  );
}
