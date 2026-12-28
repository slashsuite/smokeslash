import { SYNTHETIC_TOKEN_PREFIX, type SyntheticCredential } from "./http-types.ts";

const SYNTHETIC_TOKEN_PATTERN = /^smokeslash_synthetic_[A-Za-z0-9._-]{4,128}$/;

type ValidatedCredential = Readonly<{
  providers: ReadonlySet<string>;
}>;

export function isSyntheticToken(token: string): boolean {
  return SYNTHETIC_TOKEN_PATTERN.test(token);
}

export function validateCredentials(
  credentials: readonly SyntheticCredential[],
): ReadonlyMap<string, ValidatedCredential> {
  if (credentials.length === 0) throw new Error("at least one synthetic credential is required");
  const seen = new Map<string, ValidatedCredential>();
  for (const credential of credentials) {
    if (!isSyntheticToken(credential.token)) {
      throw new Error(
        `credential token must be an explicit synthetic token starting with ${SYNTHETIC_TOKEN_PREFIX}`,
      );
    }
    if (seen.has(credential.token)) throw new Error("duplicate synthetic credential token");
    if (credential.providers.length === 0) {
      throw new Error("synthetic credential must allow at least one provider");
    }
    const providers = new Set(credential.providers.map((p) => p.trim()));
    if (providers.has("")) throw new Error("invalid provider in synthetic credential");
    seen.set(credential.token, { providers });
  }
  return seen;
}

function extractBearerToken(header: string | null): string | null {
  if (!header) return null;
  const space = header.indexOf(" ");
  if (space === -1 || header.slice(0, space).toLowerCase() !== "bearer") return null;
  const token = header.slice(space + 1).trim();
  return token && !/\s/.test(token) ? token : null;
}

export function authenticate(
  request: Request,
  credentials: ReadonlyMap<string, ValidatedCredential>,
): ValidatedCredential | null {
  const presented = extractBearerToken(request.headers.get("authorization"));
  if (!presented) return null;
  return credentials.get(presented) ?? null;
}
