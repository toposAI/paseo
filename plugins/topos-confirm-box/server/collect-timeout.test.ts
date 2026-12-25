import assert from "node:assert/strict";
import { test } from "node:test";
import { afterTimeout, gateStampWork, withTimeout } from "./collect-timeout.js";

test("返らない仕事があっても、時間内に null で返る(サイドバーを待たせない)", async () => {
  const never = new Promise<string>(() => {});
  const started = Date.now();
  const got = await withTimeout(never, 30);
  assert.equal(got, null);
  assert.ok(Date.now() - started < 1_000);
});

test("時間内に終わった仕事はその値を返す", async () => {
  assert.equal(await withTimeout(Promise.resolve("ok"), 1_000), "ok");
});

test("仕事の例外は時間切れと区別して、そのまま投げる", async () => {
  await assert.rejects(withTimeout(Promise.reject(new Error("boom")), 1_000), /boom/);
});

test("仕事が先に終わったらタイマーは残さない", async () => {
  await withTimeout(Promise.resolve(1), 60_000);
  const timers = process.getActiveResourcesInfo().filter((r) => r === "Timeout");
  assert.equal(timers.length, 0);
});

test("時間切れの後: 前回の一覧があればそれを stale で返す(known も立つ)", () => {
  const got = afterTimeout({ n: 1 }, () => ({ n: 0 }));
  assert.deepEqual(got, { out: { n: 1 }, known: true, stale: true });
});

test("時間切れの後: 前回の一覧が無ければ空の一覧を known 偽で返す", () => {
  const got = afterTimeout<{ n: number }>(null, () => ({ n: 0 }));
  assert.deepEqual(got, { out: { n: 0 }, known: false, stale: false });
});

const deferred = () => {
  let resolve!: (v: string) => void;
  const promise = new Promise<string>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};

test("指紋: 時間内に終わる回は毎回読み直す(古い指紋を使い回さない)", async () => {
  let n = 0;
  const gate = gateStampWork(async () => `s${++n}`, 1_000, "timeout");
  assert.equal(await gate.run(), "s1");
  assert.equal(await gate.run(), "s2");
  assert.equal(n, 2);
});

test("指紋: 時間切れの読み取りが終わるまで、新しく読まず同じものを待つ", async () => {
  let starts = 0;
  const hung = deferred();
  const gate = gateStampWork(
    () => {
      starts += 1;
      return starts === 1 ? hung.promise : Promise.resolve("fresh");
    },
    20,
    "stamp-timeout",
  );
  assert.equal(await gate.run(), "stamp-timeout");
  assert.equal(await gate.run(), "stamp-timeout");
  assert.equal(starts, 1, "固まった読み取りの間は新しく読まない");
  hung.resolve("late");
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(await gate.run(), "fresh", "終わったら覚えを消し、次の回は新しく読む");
  assert.equal(starts, 2);
});

test("指紋: invalidate の後は、それより前に始まった読み取りの結果を使わない", async () => {
  let starts = 0;
  const hung = deferred();
  const gate = gateStampWork(
    () => {
      starts += 1;
      return starts === 1 ? hung.promise : Promise.resolve("after-write");
    },
    20,
    "stamp-timeout",
  );
  assert.equal(await gate.run(), "stamp-timeout");
  gate.reset();
  assert.equal(await gate.run(), "after-write");
  hung.resolve("before-write");
  await new Promise((r) => setTimeout(r, 5));
  // 時間内に終わった回は毎回読み直すので、3回目は新しく読んだ結果になる(前の結果は使わない)
  assert.equal(await gate.run(), "after-write");
  assert.equal(starts, 3);
});
