// Slow live-timeline delivery log. Only times, ids and sizes: never message bodies.
export const SLOW_DELIVERY_MS = 1_000;
export const HIGH_BUFFERED_BYTES = 1024 * 1024;
export const MAX_LOGS_PER_WINDOW = 60;
const WINDOW_MS = 60_000;

export interface DeliveryInput {
  agentId: string;
  seq: number | null;
  callId: string | null;
  eventAt: string;
  bytes: number;
  bufferedAmount: number | null;
  deviceType: "web" | "mobile" | null;
}

export interface ClientTimelineLag {
  count: number;
  maxMs: number;
  slowCount: number;
  maxFrameWaitMs: number;
}

type Log = (fields: Record<string, unknown>, message: string) => void;

export class TimelineDeliveryTrace {
  private windowStartedAt = 0;
  private logged = 0;
  private dropped = 0;

  constructor(
    private readonly log: Log,
    private readonly clock: () => number = Date.now,
  ) {}

  recordSent(input: DeliveryInput): void {
    const sentAt = this.clock();
    const ingestToSendMs = sentAt - Date.parse(input.eventAt);
    const slow = ingestToSendMs >= SLOW_DELIVERY_MS;
    if (!slow && (input.bufferedAmount ?? 0) < HIGH_BUFFERED_BYTES) return;
    this.write("timeline_delivery_slow", {
      agentId: input.agentId,
      seq: input.seq,
      callId: input.callId,
      eventAt: input.eventAt,
      sentAt: new Date(sentAt).toISOString(),
      ingestToSendMs,
      bytes: input.bytes,
      bufferedAmount: input.bufferedAmount,
      deviceType: input.deviceType,
    });
  }

  recordClientLag(deviceType: "web" | "mobile", lag: ClientTimelineLag): void {
    if (lag.maxMs < SLOW_DELIVERY_MS && lag.maxFrameWaitMs < SLOW_DELIVERY_MS) return;
    this.write("timeline_client_lag", {
      deviceType,
      count: lag.count,
      maxMs: lag.maxMs,
      slowCount: lag.slowCount,
      maxFrameWaitMs: lag.maxFrameWaitMs,
    });
  }

  private write(message: string, fields: Record<string, unknown>): void {
    const now = this.clock();
    if (now - this.windowStartedAt >= WINDOW_MS) {
      this.windowStartedAt = now;
      this.logged = 0;
    }
    if (this.logged >= MAX_LOGS_PER_WINDOW) {
      this.dropped += 1;
      return;
    }
    this.logged += 1;
    this.log({ ...fields, droppedBefore: this.dropped }, message);
    this.dropped = 0;
  }
}
