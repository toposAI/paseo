import { strict as assert } from "node:assert";
import test from "node:test";
import {
  LIST_PAGE_SIZE,
  hasMoreItems,
  limitToInclude,
  nextLimit,
  pagedSlice,
  resetLimit,
} from "./list-page.js";

// 2026-12-27「確認箱を5つずつくらいでだして、優先度の高いものから」の再発防止:
// 上位5件だけ出し、「次へ」で全件に届く。5件以下なら全部出し、次へは出さない。

test("上位5件だけを優先度順のまま出す", () => {
  const rows = Array.from({ length: 12 }, (_, i) => `件${i + 1}`);
  assert.deepEqual(pagedSlice(rows, LIST_PAGE_SIZE), ["件1", "件2", "件3", "件4", "件5"]);
});

test("次へで5件ずつ増え、全件に届く", () => {
  const total = 12;
  let limit = resetLimit();
  limit = nextLimit(total, limit);
  assert.equal(limit, 10);
  limit = nextLimit(total, limit);
  assert.equal(limit, 12);
  assert.equal(nextLimit(total, limit), 12);
});

test("5件以下なら全部出し、次へは出さない", () => {
  assert.equal(pagedSlice([1, 2, 3], LIST_PAGE_SIZE).length, 3);
  assert.equal(hasMoreItems(3, LIST_PAGE_SIZE), false);
  assert.equal(hasMoreItems(5, LIST_PAGE_SIZE), false);
  assert.equal(hasMoreItems(6, LIST_PAGE_SIZE), true);
});

test("絞り込みを変えたら先頭の5件へ戻る", () => {
  assert.equal(resetLimit(), LIST_PAGE_SIZE);
});

// 出口レビュー指摘1の再発防止: 6件目以降のカードを選んだら、そのカードを含むまで広げる。
// 広げないと「次へ」・件数行から画面に無いカードへ跳び、何も開かない(既読だけ消える)。
test("範囲外のカードを選んだら、その位置を含むページまで広げる", () => {
  assert.equal(limitToInclude(0, LIST_PAGE_SIZE), 5);
  assert.equal(limitToInclude(4, LIST_PAGE_SIZE), 5);
  assert.equal(limitToInclude(5, LIST_PAGE_SIZE), 10);
  assert.equal(limitToInclude(9, LIST_PAGE_SIZE), 10);
  assert.equal(limitToInclude(11, LIST_PAGE_SIZE), 15);
  assert.equal(limitToInclude(5, 12), 12);
  assert.equal(limitToInclude(-1, LIST_PAGE_SIZE), 5);
});
