import type { Message } from "./types.ts";

export function redact({ recipients, content, template, attachments, resource }: Message) {
  const links: string[] = [];
  function clean(value: string) {
    return value.replace(
      // Consume ordinary words too, so a long non-URL never rescans each suffix.
      /[a-zA-Z][a-zA-Z0-9+.-]*(:\/\/[^\s<>"]+)?/g,
      (url: string, tail: string | undefined, offset: number) => {
        if (!tail) return url;
        let end = url.length;
        while (end > url.length - tail.length + 3 && /[.,;:!?]/.test(url.charAt(end - 1))) end--;
        const opening = value[offset - 1];
        const closing = url[end - 1];
        if (
          (opening === "'" && closing === "'") ||
          (opening === "(" && closing === ")") ||
          (opening === "[" && closing === "]")
        )
          end--;
        const index = links.length;
        links.push(url.slice(0, end));
        return `[link:${index}]${url.slice(end)}`;
      },
    );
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
