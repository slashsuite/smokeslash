import type { Message } from "./types.ts";

function linkEnd(url: string, tail: string, quoted: boolean) {
  const excess = new Map([
    [")", tail.split(")").length - tail.split("(").length],
    ["]", tail.split("]").length - tail.split("[").length],
    ["'", quoted ? 1 : 0],
  ]);
  let end = url.length;
  while (end > url.length - tail.length + 3) {
    const last = url.charAt(end - 1);
    const count = excess.get(last) ?? 0;
    if (count > 0) excess.set(last, count - 1);
    else if (!/[.,;:!?]/.test(last)) break;
    end--;
  }
  return end;
}

export function redact({ recipients, content, template, attachments, resource }: Message) {
  const links: string[] = [];
  function clean(value: string) {
    return value.replace(
      // Consume ordinary words too, so a long non-URL never rescans each suffix.
      /[a-zA-Z][a-zA-Z0-9+.-]*(:\/\/(?:(?!\]\()[^\s<>"])+)?/g,
      (url: string, tail: string | undefined, offset: number) => {
        if (!tail) return url;
        const end = linkEnd(url, tail, value[offset - 1] === "'");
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
