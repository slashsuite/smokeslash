import { SYNTHETIC_TOKEN_PREFIX, type SyntheticCredential } from "./http-types.ts";

const SYNTHETIC_TOKEN_PATTERN = /^smokeslash_synthetic_[A-Za-z0-9._-]{4,128}$/;

type ValidatedCredential = Readonly<{
  token: string;
  providers: ReadonlySet<string>;
}>;

export function isSyntheticToken(token: string): boolean {
  return SYNTHETIC_TOKEN_PATTERN.test(token);
}

export function validateCredentials(
  credentials: readonly SyntheticCredential[],
): readonly ValidatedCredential[] {
  if (credentials.length === 0) throw new Error("at least one synthetic credential is required");
  const seen = new Set<string>();
  return credentials.map((credential) => {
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
    seen.add(credential.token);
    return { token: credential.token, providers };
  });
}

async function constantTimeEqual(a: string, b: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [hashA, hashB] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(a)),
    crypto.subtle.digest("SHA-256", encoder.encode(b)),
  ]);
  const bytesA = new Uint8Array(hashA);
  const bytesB = new Uint8Array(hashB);
  let diff = 0;
  for (let i = 0; i < bytesA.length; i += 1) diff |= (bytesA[i] ?? 0) ^ (bytesB[i] ?? 0);
  return diff === 0;
}

function extractBearerToken(header: string | null): string | null {
  if (!header) return null;
  const space = header.indexOf(" ");
  if (space === -1 || header.slice(0, space).toLowerCase() !== "bearer") return null;
  const token = header.slice(space + 1).trim();
  return token && !/\s/.test(token) ? token : null;
}

export async function authenticate(
  request: Request,
  credentials: readonly ValidatedCredential[],
): Promise<ValidatedCredential | null> {
  const presented = extractBearerToken(request.headers.get("authorization"));
  if (!presented) return null;
  const matches = await Promise.all(
    credentials.map((credential) => constantTimeEqual(presented, credential.token)),
  );
  const index = matches.findIndex(Boolean);
  return index === -1 ? null : (credentials[index] ?? null);
}
