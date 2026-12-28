import type { TrustedCaptureContext, WorkspaceSender } from "./http-types.ts";

export function createTrustedCaptureContext<TContext>(
  options: Readonly<{
    sender: WorkspaceSender<TContext>;
    context: TContext;
    issuer: string;
    keyId: string;
    audience?: string;
  }>,
): TrustedCaptureContext {
  const issuer = options.issuer.trim();
  const keyId = options.keyId.trim();
  const audience = (options.audience ?? "capture").trim();
  if (!issuer) throw new Error("trusted capture context requires non-empty issuer");
  if (!keyId) throw new Error("trusted capture context requires non-empty keyId");
  if (!audience) throw new Error("trusted capture context requires non-empty audience");
  return {
    issuer,
    sign({ operation, payload, messageId }) {
      return options.sender.send(options.context, {
        audience,
        operation,
        payload,
        keyId,
        messageId,
      });
    },
  };
}
