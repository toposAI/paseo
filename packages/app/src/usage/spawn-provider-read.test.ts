import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  INITIAL_SPAWN_READ,
  READ_TIMEOUT_MS,
  REFRESH_MS,
  RETRY_MS,
  nextSpawnRead,
  pollSpawnProvider,
  spawnReadDelay,
  spawnReadStatus,
  type SpawnReadState,
} from "./spawn-provider-read";

interface Value {
  ok: boolean;
}
const ok = { ok: true };

function feed(...values: (Value | null)[]): SpawnReadState<Value> {
  return values.reduce<SpawnReadState<Value>>(nextSpawnRead, INITIAL_SPAWN_READ);
}

describe("spawn provider read state", () => {
  it("is checking before the first answer", () => {
    expect(spawnReadStatus(INITIAL_SPAWN_READ)).toBe("checking");
  });

  it("stays checking after one failure and retries in seconds", () => {
    for (const state of [feed(null), feed(ok, null), feed({ ok: false }), feed(null, null)]) {
      expect(spawnReadStatus(state)).toBe("checking");
      expect(spawnReadDelay(state)).toBe(RETRY_MS);
    }
  });

  it("is unreadable after three failures in a row", () => {
    const state = feed(null, { ok: false }, null);
    expect(spawnReadStatus(state)).toBe("unreadable");
    expect(spawnReadDelay(state)).toBe(REFRESH_MS);
    expect(spawnReadStatus(nextSpawnRead(state, null))).toBe("unreadable");
  });

  it("returns to the normal display on success and restarts the count", () => {
    const state = feed(null, null, null, ok);
    expect(spawnReadStatus(state)).toBe("ready");
    expect(spawnReadDelay(state)).toBe(REFRESH_MS);
    expect(spawnReadStatus(nextSpawnRead(state, null))).toBe("checking");
  });
});

describe("pollSpawnProvider", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reads again after the returned delay", async () => {
    const read = vi.fn<() => Promise<string>>();
    read.mockRejectedValueOnce(new Error("x")).mockResolvedValue("v");
    const seen: (string | null)[] = [];
    const stop = pollSpawnProvider(read, (v) => {
      seen.push(v);
      return RETRY_MS;
    });
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    expect(seen).toEqual([null, "v"]);
    stop();
    await vi.advanceTimersByTimeAsync(REFRESH_MS);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("counts a read that never answers as a failure and ignores its late answer", async () => {
    let late: (v: string) => void = () => {};
    const seen: (string | null)[] = [];
    const stop = pollSpawnProvider(
      () => new Promise<string>((resolve) => (late = resolve)),
      (v) => {
        seen.push(v);
        return REFRESH_MS;
      },
    );
    await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS);
    late("late");
    await vi.advanceTimersByTimeAsync(0);
    expect(seen).toEqual([null]);
    stop();
  });

  it("keeps reading when handling an answer throws", async () => {
    const read = vi.fn(async () => "v");
    const seen: (string | null)[] = [];
    const stop = pollSpawnProvider(read, (v) => {
      seen.push(v);
      if (v !== null) throw new Error("broken answer");
      return RETRY_MS;
    });
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    expect(seen).toEqual(["v", null, "v", null]);
    stop();
  });

  it("drops the answer that arrives after stop", async () => {
    const onResult = vi.fn(() => REFRESH_MS);
    pollSpawnProvider(async () => "v", onResult)();
    await vi.advanceTimersByTimeAsync(0);
    expect(onResult).not.toHaveBeenCalled();
  });
});
