// Receive delay of live timeline events, reported to the daemon with the next heartbeat.
// Numbers only. Fixed size: the accumulator never grows.
import { SLOW_TIMELINE_LAG_MS } from "./timeline-lag-limits";

export interface TimelineLag {
  count: number;
  maxMs: number;
  slowCount: number;
  maxFrameWaitMs: number;
}

const empty = (): TimelineLag => ({ count: 0, maxMs: 0, slowCount: 0, maxFrameWaitMs: 0 });
let current = empty();
let frameRequested = false;

export function recordTimelineLag(eventAtMs: number, now: number = Date.now()): void {
  const lag = now - eventAtMs;
  if (!Number.isFinite(lag)) return;
  current.count += 1;
  current.maxMs = Math.max(current.maxMs, Math.round(lag));
  if (lag >= SLOW_TIMELINE_LAG_MS) current.slowCount += 1;
  // Time until the next frame: a blocked or suspended UI shows up here, not in the receive lag.
  if (frameRequested || typeof requestAnimationFrame !== "function") return;
  frameRequested = true;
  requestAnimationFrame(() => {
    frameRequested = false;
    current.maxFrameWaitMs = Math.max(current.maxFrameWaitMs, Math.round(Date.now() - now));
  });
}

export function drainTimelineLag(): TimelineLag | undefined {
  if (current.count === 0 && current.maxFrameWaitMs === 0) return undefined;
  const drained = current;
  current = empty();
  return drained;
}
