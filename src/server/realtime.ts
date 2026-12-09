import type { ServerResponse } from "node:http";

interface SyncEvent {
  type: "change";
  sourceDeviceId: string;
  sourceClientInstanceId: string;
  changedAt: string;
}

const subscribers = new Set<ServerResponse>();

function writeEvent(response: ServerResponse, event: string, data: unknown): void {
  response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

export function addSyncSubscriber(response: ServerResponse): () => void {
  subscribers.add(response);
  writeEvent(response, "ready", { connectedAt: new Date().toISOString() });

  const keepAlive = setInterval(() => {
    if (!response.destroyed) response.write(": keep-alive\n\n");
  }, 20_000);
  keepAlive.unref();

  const remove = () => {
    clearInterval(keepAlive);
    subscribers.delete(response);
  };
  response.once("close", remove);
  response.once("error", remove);
  return remove;
}

export function broadcastSyncChange(sourceDeviceId: string, sourceClientInstanceId = ""): void {
  const payload: SyncEvent = {
    type: "change",
    sourceDeviceId,
    sourceClientInstanceId,
    changedAt: new Date().toISOString()
  };
  for (const response of subscribers) {
    if (response.destroyed) {
      subscribers.delete(response);
      continue;
    }
    writeEvent(response, "change", payload);
  }
}
