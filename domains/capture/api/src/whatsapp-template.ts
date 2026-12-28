import { validateMediaObject, type MediaValidationError } from "./whatsapp-media.ts";
import { isRecord, type WhatsAppAttachment } from "./whatsapp-types.ts";

const TEMPLATE_NAME_RE = /^[a-z0-9_]{1,512}$/;
const LANGUAGE_CODE_RE = /^[a-z]{2,3}(?:[_-][A-Za-z0-9]{2,8})*$/;
const CURRENCY_CODE_RE = /^[A-Z]{3}$/;
const PARAM_NAME_RE = /^[a-z0-9_]{1,64}$/;
const BUTTON_INDEX_RE = /^[0-9]$/;
const MAX_COMPONENTS = 10;
const MAX_TEXT_PARAM_LENGTH = 1024;
const MAX_PAYLOAD_LENGTH = 256;
const MAX_COUPON_LENGTH = 15;

export type ValidatedTemplate = Readonly<{
  name: string;
  language: string;
  variables: readonly string[];
  attachments: readonly WhatsAppAttachment[];
}>;

type ParamResult = Readonly<{
  variable: string;
  attachment?: WhatsAppAttachment;
}>;

function validateTextParam(obj: Record<string, unknown>): ParamResult | MediaValidationError {
  const text = obj["text"];
  if (typeof text !== "string" || text.length === 0 || text.length > MAX_TEXT_PARAM_LENGTH) {
    return {
      code: 131009,
      details: `Template text parameter must be a non-empty string up to ${MAX_TEXT_PARAM_LENGTH} characters`,
    };
  }
  if (obj["parameter_name"] !== undefined) {
    const name = obj["parameter_name"];
    if (typeof name !== "string" || !PARAM_NAME_RE.test(name)) {
      return { code: 131009, details: "Invalid template 'parameter_name'" };
    }
  }
  return { variable: text };
}

function validateCurrencyParam(obj: Record<string, unknown>): ParamResult | MediaValidationError {
  const cur = obj["currency"];
  if (!isRecord(cur)) {
    return { code: 131009, details: "Template currency parameter requires 'currency' object" };
  }
  const fallback = cur["fallback_value"];
  const code = cur["code"];
  const amount = cur["amount_1000"];
  if (typeof fallback !== "string" || fallback.trim().length === 0) {
    return { code: 131009, details: "Currency 'fallback_value' must be a non-empty string" };
  }
  if (typeof code !== "string" || !CURRENCY_CODE_RE.test(code)) {
    return { code: 131009, details: "Currency 'code' must be a 3-letter ISO 4217 code" };
  }
  if (typeof amount !== "number" || !Number.isSafeInteger(amount) || amount < 0) {
    return { code: 131009, details: "Currency 'amount_1000' must be a non-negative integer" };
  }
  return { variable: fallback };
}

function validateDateTimeParam(obj: Record<string, unknown>): ParamResult | MediaValidationError {
  const dt = obj["date_time"];
  if (!isRecord(dt)) {
    return { code: 131009, details: "Template date_time parameter requires 'date_time' object" };
  }
  const fallback = dt["fallback_value"];
  if (typeof fallback !== "string" || fallback.trim().length === 0) {
    return { code: 131009, details: "DateTime 'fallback_value' must be a non-empty string" };
  }
  return { variable: fallback };
}

function validateHeaderMediaParam(
  kind: "image" | "document" | "video",
  obj: Record<string, unknown>,
): ParamResult | MediaValidationError {
  const media = validateMediaObject(kind, obj[kind], false);
  if ("code" in media) return media;
  return { variable: media.sourceValue, attachment: media.attachment };
}

function validateBoundedButtonField(
  obj: Record<string, unknown>,
  expectedType: "payload" | "coupon_code",
  maxLen: number,
  label: string,
): ParamResult | MediaValidationError {
  const val = obj[expectedType];
  if (
    obj["type"] !== expectedType ||
    typeof val !== "string" ||
    val.length === 0 ||
    val.length > maxLen
  ) {
    return {
      code: 131009,
      details: `${label} button parameter requires type '${expectedType}' up to ${maxLen} characters`,
    };
  }
  return { variable: val };
}

function validateButtonParam(
  subType: string,
  obj: Record<string, unknown>,
): ParamResult | MediaValidationError {
  if (subType === "url") {
    if (obj["type"] !== "text") {
      return { code: 131009, details: "URL button parameter must have type 'text'" };
    }
    return validateTextParam(obj);
  }
  if (subType === "quick_reply") {
    return validateBoundedButtonField(obj, "payload", MAX_PAYLOAD_LENGTH, "Quick reply");
  }
  return validateBoundedButtonField(obj, "coupon_code", MAX_COUPON_LENGTH, "Copy code");
}

function validateStandardParam(
  componentType: "header" | "body",
  obj: Record<string, unknown>,
): ParamResult | MediaValidationError {
  const paramType = obj["type"];
  if (paramType === "text") return validateTextParam(obj);
  if (paramType === "currency") return validateCurrencyParam(obj);
  if (paramType === "date_time") return validateDateTimeParam(obj);
  if (
    componentType === "header" &&
    (paramType === "image" || paramType === "document" || paramType === "video")
  ) {
    return validateHeaderMediaParam(paramType, obj);
  }
  return {
    code: 131009,
    details: `Unsupported template ${componentType} parameter type`,
  };
}

function validateButtonMeta(obj: Record<string, unknown>): string | MediaValidationError {
  const subType = obj["sub_type"];
  if (subType !== "quick_reply" && subType !== "url" && subType !== "copy_code") {
    return {
      code: 131009,
      details: "Button component 'sub_type' must be 'quick_reply', 'url', or 'copy_code'",
    };
  }
  const idx = obj["index"];
  const validIdx =
    (typeof idx === "string" && BUTTON_INDEX_RE.test(idx)) ||
    (typeof idx === "number" && Number.isSafeInteger(idx) && idx >= 0 && idx <= 9);
  if (!validIdx) {
    return { code: 131009, details: "Button component 'index' must be an integer 0-9" };
  }
  return subType;
}

function parseComponentParam(
  compType: "header" | "body" | "button",
  buttonSubType: string | undefined,
  item: unknown,
): ParamResult | MediaValidationError {
  if (!isRecord(item)) {
    return { code: 100, details: "Template parameter must be an object" };
  }
  if (compType === "button" && buttonSubType !== undefined) {
    return validateButtonParam(buttonSubType, item);
  }
  return validateStandardParam(compType === "header" ? "header" : "body", item);
}

type ComponentHeader = Readonly<{
  compType: "header" | "body" | "button";
  buttonSubType?: string;
}>;

function parseComponentHeader(raw: unknown): ComponentHeader | MediaValidationError {
  if (!isRecord(raw)) {
    return { code: 100, details: "Template component must be an object" };
  }
  const compType = raw["type"];
  if (compType !== "header" && compType !== "body" && compType !== "button") {
    return { code: 131009, details: "Template component 'type' must be header, body, or button" };
  }
  if (compType !== "button") return { compType };
  const buttonSubType = validateButtonMeta(raw);
  if (typeof buttonSubType === "object") return buttonSubType;
  return { compType, buttonSubType };
}

function validateComponent(
  raw: unknown,
  variables: string[],
  attachments: WhatsAppAttachment[],
): MediaValidationError | null {
  const header = parseComponentHeader(raw);
  if ("code" in header) return header;
  const params = isRecord(raw) ? raw["parameters"] : undefined;
  if (!Array.isArray(params) || params.length === 0) {
    return { code: 100, details: "Template component 'parameters' must be a non-empty array" };
  }
  for (const item of params) {
    const parsed = parseComponentParam(header.compType, header.buttonSubType, item);
    if ("code" in parsed) return parsed;
    variables.push(parsed.variable);
    if (parsed.attachment) attachments.push(parsed.attachment);
  }
  return null;
}

function validateLanguage(raw: unknown): string | MediaValidationError {
  if (!isRecord(raw)) {
    return { code: 100, details: "Template 'language' must be an object" };
  }
  const code = raw["code"];
  if (typeof code !== "string" || !LANGUAGE_CODE_RE.test(code)) {
    return { code: 131009, details: "Invalid template language 'code'" };
  }
  if (raw["policy"] !== undefined && raw["policy"] !== "deterministic") {
    return { code: 131009, details: "Template language 'policy' must be 'deterministic'" };
  }
  return code;
}

export function validateTemplateObject(raw: unknown): ValidatedTemplate | MediaValidationError {
  if (!isRecord(raw)) {
    return { code: 100, details: "Missing or invalid 'template' object" };
  }
  const name = raw["name"];
  if (typeof name !== "string" || !TEMPLATE_NAME_RE.test(name)) {
    return {
      code: 131009,
      details: "Template 'name' must be 1-512 lowercase alphanumeric or underscore characters",
    };
  }
  const language = validateLanguage(raw["language"]);
  if (typeof language !== "string") return language;

  const variables: string[] = [];
  const attachments: WhatsAppAttachment[] = [];
  const rawComponents = raw["components"];
  if (rawComponents !== undefined) {
    if (!Array.isArray(rawComponents) || rawComponents.length > MAX_COMPONENTS) {
      return {
        code: 131009,
        details: `Template 'components' must be an array of at most ${MAX_COMPONENTS} items`,
      };
    }
    for (const component of rawComponents) {
      const err = validateComponent(component, variables, attachments);
      if (err) return err;
    }
  }
  return { name, language, variables, attachments };
}
