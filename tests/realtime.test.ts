import { EventEmitter } from "node:events";
import type { ServerResponse } from "node:http";
import { describe, expect, it } from "vitest";
import { addSyncSubscriber, broadcastSyncChange } from "../src/server/realtime.js";

class FakeResponse extends EventEmitter {
  destroyed = false;
  chunks: string[] = [];

  write(chunk: string): boolean {
    this.chunks.push(chunk);
    return true;
  }
}

describe("实时同步通知", () => {
  it("向所有在线客户端广播来源设备和变更时间", () => {
    const first = new FakeResponse();
    const second = new FakeResponse();
    const removeFirst = addSyncSubscriber(first as unknown as ServerResponse);
    const removeSecond = addSyncSubscriber(second as unknown as ServerResponse);

    broadcastSyncChange("phone-device", "phone-window");

    expect(first.chunks.join("")).toContain("event: change");
    expect(first.chunks.join("")).toContain('"sourceDeviceId":"phone-device"');
    expect(first.chunks.join("")).toContain('"sourceClientInstanceId":"phone-window"');
    expect(second.chunks.join("")).toContain("event: change");

    removeFirst();
    removeSecond();
  });
});
