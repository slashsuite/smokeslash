import type { Message } from "./types.ts";

export function redact({ recipients, content, template, attachments, resource }: Message) {
  const links: string[] = [];
  function clean(value: string) {
    return value.replace(/(?<![a-zA-Z])[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^\s<>"']+/g, (url) => {
      const index = links.length;
      links.push(url);
      return `[link:${index}]`;
    });
  }
  const message: Message = {
    recipients: recipients.map(clean),
    content: clean(content),
    ...(template && {
      template: {
        name: clean(template.name),
        language: clean(template.language),
        variables: template.variables.map(clean),
      },
    }),
    attachments: attachments.map(({ name, mediaType, size, sha256 }) => ({
      name: clean(name),
      mediaType: clean(mediaType),
      size,
      sha256: clean(sha256),
    })),
    ...(resource !== undefined && { resource: clean(resource) }),
  };
  return { message, links };
}
