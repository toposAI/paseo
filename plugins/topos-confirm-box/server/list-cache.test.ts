import assert from "node:assert/strict";
import { test } from "node:test";
import type { ConfirmBoxListOutput } from "../shared/contract.js";
import {
  allReadLabel,
  clearCachedLists,
  getCachedList,
  setCachedList,
} from "../client/list-cache.js";

test("一覧の前回表示: 最初は空、入れたものをそのまま返す。サーバーごとに分かれる", () => {
  clearCachedLists();
  assert.equal(getCachedList(), null);
  const v = {
    items: [],
    sources: [],
    dir: "d",
    generatedAt: 1,
  } as unknown as ConfirmBoxListOutput;
  const w = {
    items: [],
    sources: [],
    dir: "e",
    generatedAt: 2,
  } as unknown as ConfirmBoxListOutput;
  setCachedList(v, "srv-a");
  assert.equal(getCachedList("srv-a"), v);
  assert.equal(getCachedList("srv-b"), null); // 別サーバーには出さない
  assert.equal(getCachedList(), null);
  setCachedList(w);
  assert.equal(getCachedList(), w);
  assert.equal(getCachedList("srv-a"), v);
  clearCachedLists();
});

test("すべて既読の文言: 表示外の未読があれば件数を添える", () => {
  assert.equal(allReadLabel(0), "すべて既読");
  assert.match(allReadLabel(7), /表示外の未読 7件/);
});
