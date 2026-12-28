import { createHash } from "node:crypto";
import { isRecord, type WhatsAppAttachment, type WhatsAppMediaType } from "./whatsapp-types.ts";

const MEDIA_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_URL_LENGTH = 2048;
const MAX_CAPTION_LENGTH = 1024;
const MAX_FILENAME_LENGTH = 255;

const MEDIA_TYPES = new Set<string>(["image", "document", "audio", "video", "sticker"]);
const CAPTION_ALLOWED = new Set<WhatsAppMediaType>(["image", "document", "video"]);

const DEFAULT_MIME: Readonly<Record<WhatsAppMediaType, string>> = {
  image: "image/*",
  document: "application/octet-stream",
  audio: "audio/*",
  video: "video/*",
  sticker: "image/webp",
};

const EXT_MIME: Readonly<Record<string, string>> = {
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".mp4": "video/mp4",
  ".3gp": "video/3gpp",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".aac": "audio/aac",
  ".amr": "audio/amr",
  ".csv": "text/csv",
  ".txt": "text/plain",
};

export type MediaValidationError = Readonly<{
  code: number;
  details: string;
}>;

export type ValidatedMedia = Readonly<{
  mediaType: WhatsAppMediaType;
  sourceKind: "id" | "link";
  sourceValue: string;
  caption?: string;
  attachment: WhatsAppAttachment;
}>;

export function isWhatsAppMediaType(value: unknown): value is WhatsAppMediaType {
  return typeof value === "string" && MEDIA_TYPES.has(value);
}

function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

function parseHttpUrl(value: unknown): string | MediaValidationError {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_URL_LENGTH) {
    return { code: 131009, details: "Media 'link' must be a non-empty http or https URL" };
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return { code: 131009, details: "Media 'link' must be a valid http or https URL" };
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { code: 131009, details: "Media 'link' must use http or https protocol" };
  }
  return value;
}

function inferMimeType(mediaType: WhatsAppMediaType, filename: string): string {
  const dot = filename.lastIndexOf(".");
  if (dot > 0) {
    const ext = filename.slice(dot).toLowerCase();
    const mapped = EXT_MIME[ext];
    if (mapped) return mapped;
  }
  return DEFAULT_MIME[mediaType];
}

function deriveName(
  mediaType: WhatsAppMediaType,
  sourceKind: "id" | "link",
  sourceValue: string,
  filename: string | undefined,
): string {
  if (filename !== undefined) return filename;
  if (sourceKind === "id") return `${mediaType}-${sourceValue}`;
  const pathname = new URL(sourceValue).pathname;
  const segment = pathname.split("/").findLast((part) => part.length > 0);
  return segment && segment.length <= MAX_FILENAME_LENGTH ? segment : mediaType;
}

function validateSource(
  obj: Record<string, unknown>,
): { kind: "id" | "link"; value: string } | MediaValidationError {
  const hasId = obj["id"] !== undefined;
  const hasLink = obj["link"] !== undefined;
  if (hasId === hasLink) {
    return {
      code: 100,
      details: "Media object must specify exactly one of 'id' or 'link'",
    };
  }
  if (hasId) {
    const id = obj["id"];
    if (typeof id !== "string" || !MEDIA_ID_RE.test(id)) {
      return { code: 131009, details: "Invalid media 'id'" };
    }
    return { kind: "id", value: id };
  }
  const link = parseHttpUrl(obj["link"]);
  if (typeof link !== "string") return link;
  return { kind: "link", value: link };
}

function validateCaption(
  mediaType: WhatsAppMediaType,
  rawCaption: unknown,
  allowCaption: boolean,
): string | undefined | MediaValidationError {
  if (rawCaption === undefined) return undefined;
  if (!allowCaption || !CAPTION_ALLOWED.has(mediaType)) {
    return { code: 131009, details: `Media type '${mediaType}' does not support 'caption'` };
  }
  if (typeof rawCaption !== "string" || rawCaption.length > MAX_CAPTION_LENGTH) {
    return {
      code: 131009,
      details: `Media 'caption' must be a string up to ${MAX_CAPTION_LENGTH} characters`,
    };
  }
  return rawCaption;
}

function validateFilename(
  mediaType: WhatsAppMediaType,
  rawFilename: unknown,
): string | undefined | MediaValidationError {
  if (rawFilename === undefined) return undefined;
  if (mediaType !== "document") {
    return { code: 131009, details: `Media type '${mediaType}' does not support 'filename'` };
  }
  if (
    typeof rawFilename !== "string" ||
    rawFilename.trim().length === 0 ||
    rawFilename.length > MAX_FILENAME_LENGTH ||
    /[\\/\0]/.test(rawFilename)
  ) {
    return { code: 131009, details: "Invalid document 'filename'" };
  }
  return rawFilename;
}

export function validateMediaObject(
  mediaType: WhatsAppMediaType,
  raw: unknown,
  allowCaption = true,
): ValidatedMedia | MediaValidationError {
  if (!isRecord(raw)) {
    return { code: 100, details: `Missing or invalid '${mediaType}' media object` };
  }
  const source = validateSource(raw);
  if ("code" in source) return source;

  const caption = validateCaption(mediaType, raw["caption"], allowCaption);
  if (typeof caption === "object") return caption;

  const filename = validateFilename(mediaType, raw["filename"]);
  if (typeof filename === "object") return filename;

  const name = deriveName(mediaType, source.kind, source.value, filename);
  const attachment: WhatsAppAttachment = {
    name,
    mediaType: inferMimeType(mediaType, name),
    size: 0,
    sha256: sha256Hex(`whatsapp:${mediaType}:${source.kind}:${source.value}`),
  };
  return {
    mediaType,
    sourceKind: source.kind,
    sourceValue: source.value,
    ...(caption !== undefined && { caption }),
    attachment,
  };
}

export function formatMediaContent(media: ValidatedMedia): string {
  const ref =
    media.sourceKind === "link" ? media.sourceValue : `${media.mediaType}:${media.sourceValue}`;
  if (media.caption !== undefined && media.caption.length > 0) {
    return media.sourceKind === "link" ? `${media.caption}\n${media.sourceValue}` : media.caption;
  }
  return media.sourceKind === "link" ? `${media.mediaType}: ${ref}` : ref;
}
