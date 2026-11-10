/**
 * 選択肢の押せる/押せない(`shared/option-ack.ts`)。
 * 失敗のあと押し直せなくなる退行を二度と起こさないための固定。
 */
import assert from "node:assert/strict";
import test from "node:test";

import { optionDisabledByAck } from "./option-ack.js";

test("failed のときは押せる(押し直せる)", () => {
  assert.equal(optionDisabledByAck({ status: "failed" }), false);
});

test("sending / ok のときは押せない(二度押し・押せたか分からないを防ぐ)", () => {
  assert.equal(optionDisabledByAck({ status: "sending" }), true);
  assert.equal(optionDisabledByAck({ status: "ok" }), true);
});

test("ack が無いときは押せる", () => {
  assert.equal(optionDisabledByAck(undefined), false);
  assert.equal(optionDisabledByAck(null), false);
});
