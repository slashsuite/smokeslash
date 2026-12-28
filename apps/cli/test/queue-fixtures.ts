import type {
  QueuePropagationMessage,
  QueuePropagationEvidence,
  QueuePropagationProbe,
} from "../src/verify/queue.ts";
export interface InMemoryQueueProbeOptions {
  readonly deliver?: (
    message: QueuePropagationMessage,
    defaultEvidence: QueuePropagationEvidence,
  ) => ReturnType<QueuePropagationProbe["roundTrip"]>;
}

export function createInMemoryQueueProbe(
  options?: InMemoryQueueProbeOptions,
): QueuePropagationProbe {
  const queue: QueuePropagationMessage[] = [];
  const seenMessageIds = new Set<string>();
  let sequence = 0;

  return {
    async roundTrip(message: QueuePropagationMessage) {
      queue.push(structuredClone(message));
      const dequeued = queue.shift();
      if (dequeued === undefined) return null;
      const replayed = seenMessageIds.has(dequeued.messageId);
      seenMessageIds.add(dequeued.messageId);
      sequence += 1;
      const defaultEvidence: QueuePropagationEvidence = Object.freeze({
        tenant: dequeued.tenant,
        scope: structuredClone(dequeued.scope),
        messageId: dequeued.messageId,
        deliveryId: `delivery-${sequence}`,
      });
      if (options?.deliver !== undefined) {
        return await options.deliver(dequeued, defaultEvidence);
      }
      return replayed ? null : defaultEvidence;
    },
  };
}
