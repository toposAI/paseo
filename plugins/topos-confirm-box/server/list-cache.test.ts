import assert from "node:assert/strict";
import { test } from "node:test";
import type { ConfirmBoxListOutput } from "../shared/contract.js";
import { getCachedList, setCachedList } from "../client/list-cache.js";

test("一覧の前回表示: 最初は空、入れたものをそのまま返す", () => {
  assert.equal(getCachedList(), null);
  const v = { items: [], sources: [], dir: "d", generatedAt: 1 } as unknown as ConfirmBoxListOutput;
  setCachedList(v);
  assert.equal(getCachedList(), v);
});
