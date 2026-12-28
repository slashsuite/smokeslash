import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { parseMimeMessage } from "../src/mime.ts";

it("matches whole MIME boundaries and retains headerless nested text", () => {
  const message = [
    "To: a@example.invalid",
    "Content-Type: multipart/mixed; boundary=mix",
    "",
    "--mix",
    "Content-Type: multipart/alternative; boundary=mix-alt",
    "",
    "--mix-alt",
    "",
    "hello --mix world",
    "--mix-alt--",
    "--mix--",
  ].join("\r\n");
  expect(parseMimeMessage(Buffer.from(message))).toMatchObject({ content: "hello --mix world" });
});

it("preserves quoted filenames and raw binary attachment bytes", () => {
  const header = Buffer.from(
    'To: a@example.invalid\r\nContent-Type: application/pdf\r\nContent-Transfer-Encoding: binary\r\nContent-Disposition: attachment; filename="a;b.pdf"\r\n\r\n',
  );
  const bytes = Buffer.from([255, 254]);
  expect(parseMimeMessage(Buffer.concat([header, bytes]))).toMatchObject({
    attachments: [
      { name: "a;b.pdf", size: 2, sha256: createHash("sha256").update(bytes).digest("hex") },
    ],
  });
});

it.each([
  "=?UTF-8?Q?https=3A//example.invalid/secret?=",
  "=?UTF-8?B?aHR0cHM6Ly9leGFtcGxlLmludmFsaWQvc2VjcmV0?=",
])("omits unsupported encoded subjects from captured content: %s", (subject) => {
  const raw = Buffer.from(`To: a@example.invalid\r\nSubject: ${subject}\r\n\r\nhello`);
  expect(parseMimeMessage(raw)).toMatchObject({ content: "hello" });
});

it("omits text parts that can conceal links from redaction", () => {
  for (const [type, body] of [
    ["text/html", Buffer.from('<a href="https:&#x2F;&#x2F;example.invalid/m?t=SECRET">Join</a>')],
    [
      "text/html",
      Buffer.from(
        String.raw`<script type="application/ld+json">{"url":"https:\/\/example.invalid\/m?t=SECRET"}</script>`,
      ),
    ],
    ["text/html", Buffer.from("http&#115;://example.invalid/m?t=SECRET")],
    ["text/html", Buffer.from("https&colon;&sol;&sol;example.invalid/SECRET")],
    ["text/plain; charset=utf-16le", Buffer.from("https://example.invalid/SECRET", "utf16le")],
  ] as const) {
    const header = Buffer.from(`To: a@example.invalid\r\nContent-Type: ${type}\r\n\r\n`);
    expect(parseMimeMessage(Buffer.concat([header, body]))).toMatchObject({ content: "" });
  }
});

it("retains ordinary HTML entities and literal links for capture redaction", () => {
  const html = "<p>Don&#39;t miss it: https://example.invalid/m?t=1</p>";
  const header = "To: a@example.invalid\r\nContent-Type: text/html\r\n\r\n";
  expect(parseMimeMessage(Buffer.from(header + html))).toMatchObject({ content: html });
});

it("replaces encoded attachment names that can conceal private URLs", () => {
  const raw = Buffer.from(
    'To: a@example.invalid\r\nContent-Type: application/pdf\r\nContent-Disposition: attachment; filename="=?UTF-8?Q?https=3A//example.invalid/SECRET?="\r\n\r\nx',
  );
  expect(parseMimeMessage(raw)).toMatchObject({ attachments: [{ name: "attachment" }] });
});
