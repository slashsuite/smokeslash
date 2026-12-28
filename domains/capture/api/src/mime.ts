import { createHash } from "node:crypto";
import type { Message } from "@slashsuite/smokeslash-capture";

const HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const ADDR_SPEC = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;
const BASE64URL = /^[A-Za-z0-9_-]+={0,2}$/;
const MAX_MIME_DEPTH = 8;

type Attachment = Message["attachments"][number];

export type ParsedEmail = Readonly<{
  recipients: readonly string[];
  content: string;
  attachments: readonly Attachment[];
}>;

export function isValidEmailAddress(value: string): boolean {
  return value.length <= 254 && ADDR_SPEC.test(value);
}

type Base64UrlResult =
  | Readonly<{ ok: true; bytes: Uint8Array }>
  | Readonly<{ ok: false; reason: "invalid" | "too_large" }>;

function validatedBase64UrlLength(value: string): number | null {
  if (!BASE64URL.test(value)) return null;
  const padIndex = value.indexOf("=");
  const invalidLength = padIndex !== -1 ? value.length % 4 !== 0 : value.length % 4 === 1;
  if (invalidLength) return null;
  const dataLength = padIndex === -1 ? value.length : padIndex;
  return Math.floor((dataLength * 3) / 4);
}

export function decodeBase64Url(value: string, maxBytes?: number): Base64UrlResult {
  if (!value) return { ok: false, reason: "invalid" };
  if (maxBytes !== undefined && value.length > Math.ceil(maxBytes / 3) * 4) {
    return { ok: false, reason: "too_large" };
  }
  const decodedLength = validatedBase64UrlLength(value);
  if (decodedLength === null) return { ok: false, reason: "invalid" };
  if (maxBytes !== undefined && decodedLength > maxBytes) {
    return { ok: false, reason: "too_large" };
  }
  const standard = value.replaceAll("-", "+").replaceAll("_", "/");
  const pad = standard.length % 4;
  const padded = pad === 0 ? standard : standard + "=".repeat(4 - pad);
  const bytes = Uint8Array.from(Buffer.from(padded, "base64"));
  if (bytes.byteLength !== decodedLength) return { ok: false, reason: "invalid" };
  return { ok: true, bytes };
}

function splitHeaderBody(raw: string): { head: string; body: string } {
  if (raw.startsWith("\r\n") || raw.startsWith("\n"))
    return { head: "", body: raw.replace(/^\r?\n/, "") };
  const crlf = raw.indexOf("\r\n\r\n");
  const lf = raw.indexOf("\n\n");
  if (crlf !== -1 && (lf === -1 || crlf < lf)) {
    return { head: raw.slice(0, crlf), body: raw.slice(crlf + 4) };
  }
  if (lf !== -1) {
    return { head: raw.slice(0, lf), body: raw.slice(lf + 2) };
  }
  return { head: raw, body: "" };
}

function parseHeaders(rawHead: string): Map<string, string[]> | null {
  const headers = new Map<string, string[]>();
  if (!rawHead.trim()) return headers;
  const unfolded = Buffer.from(rawHead, "latin1")
    .toString("utf8")
    .replace(/\r?\n[ \t]+/g, " ");
  for (const line of unfolded.split(/\r?\n/)) {
    if (!line) continue;
    const colon = line.indexOf(":");
    if (colon <= 0) return null;
    const name = line.slice(0, colon);
    if (!HEADER_NAME.test(name)) return null;
    const key = name.toLowerCase();
    const list = headers.get(key) ?? [];
    list.push(line.slice(colon + 1).trim());
    headers.set(key, list);
  }
  return headers;
}

function splitUnquoted(value: string, separator: string): string[] {
  const parts: string[] = [];
  let current = "";
  let inQuotes = false;
  let escaped = false;
  for (const ch of value) {
    if (escaped) {
      current += ch;
      escaped = false;
    } else if (ch === "\\" && inQuotes) {
      current += ch;
      escaped = true;
    } else if (ch === '"') {
      inQuotes = !inQuotes;
      current += ch;
    } else if (ch === separator && !inQuotes) {
      parts.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  parts.push(current);
  return parts;
}

function extractAddress(entry: string): string | null {
  const trimmed = entry.trim();
  if (!trimmed) return null;
  const lt = trimmed.lastIndexOf("<");
  const gt = trimmed.lastIndexOf(">");
  const addr = lt !== -1 && gt === trimmed.length - 1 ? trimmed.slice(lt + 1, gt).trim() : trimmed;
  const normalized = addr.toLowerCase();
  return isValidEmailAddress(normalized) ? normalized : null;
}

function parseAddressHeader(values: readonly string[]): string[] | null {
  const out: string[] = [];
  for (const value of values) {
    for (const part of splitUnquoted(value, ",")) {
      if (!part.trim()) continue;
      const addr = extractAddress(part);
      if (!addr) return null;
      out.push(addr);
    }
  }
  return out;
}

function parseParams(header: string): { value: string; params: Map<string, string> } {
  const [first = "", ...rest] = splitUnquoted(header, ";");
  const params = new Map<string, string>();
  for (const segment of rest) {
    const eq = segment.indexOf("=");
    if (eq <= 0) continue;
    const k = segment.slice(0, eq).trim().toLowerCase();
    const rawVal = segment.slice(eq + 1).trim();
    const val = rawVal.startsWith('"') && rawVal.endsWith('"') ? rawVal.slice(1, -1) : rawVal;
    params.set(k, val);
  }
  return { value: first.trim().toLowerCase(), params };
}

function decodeQuotedPrintable(text: string): Uint8Array {
  const joined = text.replace(/=\r?\n/g, "");
  const bytes: number[] = [];
  let i = 0;
  while (i < joined.length) {
    if (joined[i] === "=" && /^[0-9A-Fa-f]{2}$/.test(joined.slice(i + 1, i + 3))) {
      bytes.push(Number.parseInt(joined.slice(i + 1, i + 3), 16));
      i += 3;
    } else {
      bytes.push(joined.charCodeAt(i) & 0xff);
      i += 1;
    }
  }
  return Uint8Array.from(bytes);
}

function decodeTransferBody(body: string, encoding: string): Uint8Array {
  const enc = encoding.trim().toLowerCase();
  if (enc === "base64") {
    const compact = body.replace(/\s+/g, "");
    return Uint8Array.from(Buffer.from(compact, "base64"));
  }
  if (enc === "quoted-printable") return decodeQuotedPrintable(body);
  return Buffer.from(body, "latin1");
}

type CollectedParts = {
  plain: string[];
  html: string[];
  attachments: Attachment[];
};

function collectMultipart(
  body: string,
  boundary: string,
  out: CollectedParts,
  depth: number,
): void {
  const delimiter = `--${boundary}`;
  let start: number | undefined;
  for (const line of body.matchAll(/^--[^\r\n]*/gm)) {
    const marker = line[0].trimEnd();
    if (marker !== delimiter && marker !== delimiter + "--") continue;
    const previous = start;
    start = line.index + line[0].length;
    if (previous !== undefined) {
      const segment = body
        .slice(previous, line.index)
        .replace(/^\r?\n/, "")
        .replace(/\r?\n$/, "");
      const { head, body: partBody } = splitHeaderBody(segment);
      const headers = parseHeaders(head);
      if (headers) collectEntity(headers, partBody, out, depth + 1);
    }
    if (marker !== delimiter) break;
  }
}

function isAttachmentPart(
  disposition: string,
  filename: string | undefined,
  mediaType: string,
): boolean {
  if (disposition === "attachment") return true;
  return filename !== undefined && mediaType !== "text/plain" && mediaType !== "text/html";
}

function pushTextPart(bytes: Uint8Array, mediaType: string, out: CollectedParts): void {
  const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes).trim();
  if (!text || text.includes("\0")) return;
  if (mediaType === "text/plain") out.plain.push(text);
  else if (
    mediaType === "text/html" &&
    !/<script\b|\\/i.test(text) &&
    !/&#(?:0*(?:47|58)(?!\d)|x0*(?:2f|3a)(?![\da-f]))|&(?:colon|sol);|&#?\w+;?:\/\//i.test(text)
  )
    out.html.push(text);
}

function firstHeader(headers: Map<string, string[]>, key: string, fallback = ""): string {
  return headers.get(key)?.[0] ?? fallback;
}

function collectLeafPart(
  headers: Map<string, string[]>,
  ct: { value: string; params: Map<string, string> },
  body: string,
  out: CollectedParts,
): void {
  const mediaType = ct.value || "text/plain";
  const cd = parseParams(firstHeader(headers, "content-disposition"));
  const bytes = decodeTransferBody(body, firstHeader(headers, "content-transfer-encoding", "7bit"));
  const filename = cd.params.get("filename") ?? ct.params.get("name");
  if (isAttachmentPart(cd.value, filename, mediaType)) {
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    out.attachments.push({
      name: filename && !filename.includes("=?") ? filename : "attachment",
      mediaType,
      size: bytes.byteLength,
      sha256,
    });
    return;
  }
  const charset = ct.params.get("charset");
  if (!charset || /^(?:utf-?8|us-ascii|ascii)$/i.test(charset)) pushTextPart(bytes, mediaType, out);
}

function collectEntity(
  headers: Map<string, string[]>,
  body: string,
  out: CollectedParts,
  depth: number,
): void {
  const ct = parseParams(firstHeader(headers, "content-type", "text/plain"));
  if (ct.value.startsWith("multipart/")) {
    const boundary = ct.params.get("boundary");
    if (boundary && depth < MAX_MIME_DEPTH) collectMultipart(body, boundary, out, depth);
    return;
  }
  collectLeafPart(headers, ct, body, out);
}

function collectRecipients(
  headers: Map<string, string[]>,
): { recipients: string[] } | { error: string } {
  const seen = new Set<string>();
  for (const [key, label] of [
    ["to", "To"],
    ["cc", "Cc"],
    ["bcc", "Bcc"],
  ] as const) {
    const values = headers.get(key);
    if (!values) continue;
    const parsed = parseAddressHeader(values);
    if (!parsed) return { error: `Invalid ${label} header` };
    for (const addr of parsed) seen.add(addr);
  }
  if (seen.size === 0) return { error: "Recipient address required" };
  return { recipients: [...seen] };
}

function validateFrom(headers: Map<string, string[]>): string | null {
  const from = headers.get("from");
  if (!from) return null;
  const parsed = parseAddressHeader(from);
  return parsed && parsed.length === 1 ? null : "Invalid From header";
}

function formatContent(subject: string, collected: CollectedParts): string {
  const textParts = collected.plain.length > 0 ? collected.plain : collected.html;
  const bodyText = textParts.join("\n\n");
  if (!subject) return bodyText;
  if (!bodyText) return `Subject: ${subject}`;
  return `Subject: ${subject}\n\n${bodyText}`;
}

export function parseMimeMessage(bytes: Uint8Array): ParsedEmail | { error: string } {
  const raw = Buffer.from(bytes).toString("latin1");
  const { head, body } = splitHeaderBody(raw);
  const headers = parseHeaders(head);
  if (!headers) return { error: "Malformed RFC 2822 headers" };

  const fromErr = validateFrom(headers);
  if (fromErr) return { error: fromErr };

  const rcpt = collectRecipients(headers);
  if ("error" in rcpt) return rcpt;

  const collected: CollectedParts = { plain: [], html: [], attachments: [] };
  collectEntity(headers, body, collected, 0);

  const subject = headers.get("subject")?.[0]?.trim() ?? "";
  return {
    recipients: rcpt.recipients,
    // Unsupported encoded words can conceal links from the inspector redactor.
    content: formatContent(subject.includes("=?") ? "" : subject, collected),
    attachments: collected.attachments,
  };
}
