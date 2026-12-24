import type { Provider } from "../src/index.ts";
export const provider: Provider = {
  name: "sample",
  operations: ["send"],
  refusal: { status: 503, body: null },
  handle(_operation, { body }) {
    if (typeof body !== "string")
      return { accepted: false, reason: "text required", response: { status: 400, body: null } };
    return {
      accepted: true,
      response: { status: 201, body: { id: crypto.randomUUID() } },
      message: {
        recipients: ["test@example.invalid"],
        content: body,
        template: { name: "notice", language: "en", variables: ["custom+app://private"] },
        attachments: [
          {
            name: "example.txt",
            mediaType: "text/plain",
            size: 0,
            sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
          },
        ],
      },
    };
  },
  callback(capture, event, now) {
    return { id: capture.id, event, now };
  },
};
