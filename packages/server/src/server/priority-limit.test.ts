import { expect, test } from "vitest";

import { createPriorityLimit } from "./priority-limit.js";

function setup() {
  const limit = createPriorityLimit(1);
  const order: string[] = [];
  let release = () => {};
  const blocker = limit.run(
    {},
    false,
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  const add = (name: string, urgent: boolean, key: object = {}) =>
    limit.run(key, urgent, () => void order.push(name));
  return { limit, order, add, blocker, release: () => release() };
}

test("an urgent task and a promoted task pass the background queue", async () => {
  const { limit, order, add, release } = setup();
  const key = {};
  const tasks = [add("bg1", false), add("bg2", false, key), add("user", true)];
  limit.promote(key);
  await Promise.resolve();
  release();
  await Promise.all(tasks);
  expect(order).toEqual(["user", "bg2", "bg1"]);
});

test("clearQueue rejects waiting tasks", async () => {
  const { limit, add, release, blocker } = setup();
  const waiting = add("bg", false);
  await Promise.resolve();
  limit.clearQueue();
  await expect(waiting).rejects.toThrow("cleared");
  release();
  await blocker;
});

test("a failing task frees its slot", async () => {
  const limit = createPriorityLimit(1);
  await expect(limit.run({}, false, () => Promise.reject(new Error("x")))).rejects.toThrow("x");
  await expect(limit.run({}, false, () => 1)).resolves.toBe(1);
});

test("a background task still runs while urgent tasks keep arriving", async () => {
  const { order, add, release } = setup();
  const tasks = [add("bg", false)];
  for (let i = 1; i <= 6; i++) tasks.push(add(`u${i}`, true));
  await Promise.resolve();
  release();
  await Promise.all(tasks);
  expect(order).toEqual(["u1", "u2", "u3", "u4", "bg", "u5", "u6"]);
});

test("cancel drops only the waiting task with that key", async () => {
  const { limit, add, release } = setup();
  const key = {};
  const drop = add("drop", false, key);
  const keep = add("keep", false);
  await Promise.resolve();
  expect(limit.cancel(key)).toBe(true);
  expect(limit.cancel({})).toBe(false);
  await expect(drop).rejects.toThrow("cleared");
  release();
  await expect(keep).resolves.toBeUndefined();
  expect(limit.pendingCount).toBe(0);
});
