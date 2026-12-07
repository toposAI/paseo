import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createFileObserver } from "./index.js";
import { createSharedDirectoryWatches, type OpenDirectoryWatch } from "./shared-watch.js";

let root: string;
const opened: Array<{ closed: boolean; fail: (error: Error) => void; emit: () => void }> = [];

const open: OpenDirectoryWatch = (_path, listener) => {
  const record = { closed: false, fail: (_: Error) => {}, emit: () => listener("change", "a") };
  opened.push(record);
  return {
    close: () => {
      record.closed = true;
    },
    on: (_event, onError) => {
      record.fail = onError;
    },
  };
};

beforeEach(async () => {
  opened.length = 0;
  root = await mkdtemp(join(tmpdir(), "shared-watch-"));
});

afterEach(async () => {
  vi.useRealTimers();
  await rm(root, { recursive: true, force: true });
});

test.runIf(process.platform === "darwin")(
  "100 observations of one root use one native watch that closes after all leave",
  async () => {
    const observer = createFileObserver({ watch: open, lingerMs: 1_000 });
    const subscriptions = await Promise.all(
      Array.from({ length: 100 }, () => observer.subscribe(root, () => {})),
    );
    expect(opened).toHaveLength(1);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await Promise.all(subscriptions.map((subscription) => subscription.unsubscribe()));
    expect(opened[0].closed).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(opened[0].closed).toBe(true);
    await observer.close();
  },
);

test("reopening within the linger period reuses the watch", () => {
  vi.useFakeTimers();
  const watches = createSharedDirectoryWatches(open, 1_000);
  for (let index = 0; index < 100; index += 1) watches.watch(root, () => {}).close();
  expect(opened).toHaveLength(1);
  const handle = watches.watch(root, () => {});
  vi.advanceTimersByTime(5_000);
  expect(opened[0].closed).toBe(false);
  handle.close();
  watches.dispose();
  expect(opened[0].closed).toBe(true);
});

test("events reach current users only and an error drops the shared watch", () => {
  const watches = createSharedDirectoryWatches(open, 1_000);
  const first = vi.fn();
  const second = vi.fn();
  const onError = vi.fn();
  watches.watch(root, first).close();
  watches.watch(root, second).on("error", onError);
  opened[0].emit();
  expect(first).not.toHaveBeenCalled();
  expect(second).toHaveBeenCalledTimes(1);
  opened[0].fail(new Error("boom"));
  expect(onError).toHaveBeenCalledTimes(1);
  expect(opened[0].closed).toBe(true);
  watches.watch(root, () => {});
  expect(opened).toHaveLength(2);
  watches.dispose();
});

test("a directory recreated at the same path gets a fresh watch", async () => {
  const watches = createSharedDirectoryWatches(open, 1_000);
  const target = join(root, "tree");
  await mkdir(target);
  watches.watch(target, () => {}).close();
  await rm(target, { recursive: true });
  // Occupy the freed inode so the new directory cannot receive it again.
  await mkdir(join(root, "other"));
  await mkdir(target);
  watches.watch(target, () => {});
  expect(opened).toHaveLength(2);
  expect(opened[0].closed).toBe(true);
  watches.dispose();
});

test("a listener that resubscribes during delivery is not called again for that event", () => {
  const watches = createSharedDirectoryWatches(open, 1_000);
  let calls = 0;
  const subscribe = () => {
    const handle = watches.watch(root, () => {
      calls += 1;
      handle.close();
      if (calls < 5) subscribe();
    });
  };
  subscribe();
  opened[0].emit();
  expect(calls).toBe(1);
  watches.dispose();
});
