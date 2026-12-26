import { describe, expect, it } from "vitest";
import { MAX_LOGS_PER_WINDOW, TimelineDeliveryTrace } from "./timeline-delivery-trace.js";

function setup() {
  const logs: Array<Record<string, unknown>> = [];
  let now = 100_000;
  const trace = new TimelineDeliveryTrace(
    (fields) => logs.push(fields),
    () => now,
  );
  const send = (ageMs: number, extra: Record<string, unknown> = {}) =>
    trace.recordSent({
      agentId: "a",
      seq: 1,
      callId: "c",
      eventAt: new Date(now - ageMs).toISOString(),
      bytes: 10,
      bufferedAmount: 0,
      deviceType: "web",
      ...extra,
    });
  return { logs, trace, send, advance: (ms: number) => (now += ms) };
}

describe("TimelineDeliveryTrace", () => {
  it("logs only slow or backed-up deliveries", () => {
    const { logs, send } = setup();
    send(5);
    send(1_500);
    send(5, { bufferedAmount: 2 * 1024 * 1024 });
    expect(logs).toHaveLength(2);
  });

  it("never copies extra fields such as message text or keys", () => {
    const { logs, send } = setup();
    send(1_500, { text: "secret body", token: "secret-key" });
    expect(JSON.stringify(logs)).not.toContain("secret");
  });

  it("caps log lines per window and reports how many were dropped", () => {
    const { logs, send, advance } = setup();
    for (let i = 0; i < MAX_LOGS_PER_WINDOW + 5; i += 1) send(2_000);
    expect(logs).toHaveLength(MAX_LOGS_PER_WINDOW);
    advance(60_000);
    send(2_000);
    expect(logs.at(-1)?.droppedBefore).toBe(5);
  });
});
