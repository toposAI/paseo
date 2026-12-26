import { describe, expect, it } from "vitest";
import { drainTimelineLag, recordTimelineLag } from "./timeline-lag";

describe("timeline lag accumulator", () => {
  it("keeps only counts and maxima, then resets", () => {
    for (let i = 0; i < 10_000; i += 1) recordTimelineLag(0, i % 2 === 0 ? 10 : 2_000);
    expect(drainTimelineLag()).toEqual({
      count: 10_000,
      maxMs: 2_000,
      slowCount: 5_000,
      maxFrameWaitMs: 0,
    });
    expect(drainTimelineLag()).toBeUndefined();
  });
});
