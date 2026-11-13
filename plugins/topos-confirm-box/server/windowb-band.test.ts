import assert from "node:assert/strict";
import test from "node:test";
import { bandText, openJobCount } from "../shared/windowb-band.js";

// 2026-10-30 ユーザー指示「窓口Bの会話の上に細い帯『指示 N件・赤1』」
test("取得できていないときは帯を出さない(null)", () => {
  assert.equal(bandText(null), null);
});

test("赤があれば「指示 N件・赤M」、無ければ「指示 N件」", () => {
  assert.equal(bandText({ total: 12, alerts: 1 }), "指示 12件・赤1");
  assert.equal(bandText({ total: 0, alerts: 0 }), "指示 0件");
});

// 2026-11-10 ユーザー原文「指示371件ってなってるけど、完了してるものは除外してよ、、、」。
// 帯の件数は仕事の行と同じ数え方(未完了 = jobTotal - jobsDone)。
test("帯の件数は未完了の仕事だけ(済みは数えない)", () => {
  assert.equal(bandText({ total: 371, alerts: 0, jobTotal: 120, jobsDone: 110 }), "指示 10件");
  assert.equal(bandText({ total: 371, alerts: 2, jobTotal: 120, jobsDone: 110 }), "指示 10件・赤2");
  assert.equal(openJobCount({ total: 371, jobTotal: 120, jobsDone: 110 }), 10);
});

test("job の欄が無い古い JSON は total に落とす(負にしない)", () => {
  assert.equal(bandText({ total: 371, alerts: 0 }), "指示 371件");
  assert.equal(openJobCount({ total: 5, jobTotal: 2, jobsDone: 3 }), 0);
});
