import assert from "node:assert/strict";
import { test } from "node:test";
import { withTimeout } from "./collect-timeout.js";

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
