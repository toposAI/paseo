import assert from "node:assert/strict";
import { test } from "node:test";
import {
  UI_SCOPE_LABELS,
  UI_SCOPE_STORAGE_KEY,
  filterByScope,
  isUiChangeCard,
  loadStoredUiScope,
  normalizeUiScope,
  saveStoredUiScope,
  scopeCounts,
} from "../shared/ui-scope.js";

const ab = [{ id: "a" }, { id: "b" }];
const ui1 = { id: "1", subject: "UIの最終チェック: 設定", group: null, options: ab };
const ui2 = { id: "2", subject: "別の件", group: "ui-final-check", options: [] };
const other = { id: "3", subject: "通常の判断", group: "f80", options: ab };
const rows = [ui1, other, ui2];

test("UI確認カードを機械で見分ける", () => {
  assert.equal(isUiChangeCard(ui1), true);
  assert.equal(isUiChangeCard(ui2), true);
  assert.equal(isUiChangeCard(other), false);
});

test("切替ごとに振り分け、順序を保つ", () => {
  assert.deepEqual(
    filterByScope(rows, "ui").map((r) => r.id),
    ["1", "2"],
  );
  assert.deepEqual(
    filterByScope(rows, "other").map((r) => r.id),
    ["3"],
  );
  assert.deepEqual(
    filterByScope(rows, "all").map((r) => r.id),
    ["1", "3", "2"],
  );
});

test("各ボタンの件数", () => {
  assert.deepEqual(scopeCounts(rows), { ui: 2, other: 1, all: 3 });
  assert.deepEqual(scopeCounts([]), { ui: 0, other: 0, all: 0 });
});

test("選択は保存して読み戻せ、壊れた値・保存不可でも落ちない", () => {
  const mem = new Map<string, string>();
  const storage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
  };
  assert.equal(loadStoredUiScope(storage), "all");
  assert.equal(saveStoredUiScope(storage, "ui"), true);
  assert.equal(mem.get(UI_SCOPE_STORAGE_KEY), "ui");
  assert.equal(loadStoredUiScope(storage), "ui");
  mem.set(UI_SCOPE_STORAGE_KEY, "zzz");
  assert.equal(loadStoredUiScope(storage), "all");
  assert.equal(normalizeUiScope(undefined), "all");
  assert.equal(saveStoredUiScope(undefined, "ui"), false);
  const throwing = {
    setItem: () => {
      throw new Error("denied");
    },
  };
  assert.equal(saveStoredUiScope(throwing, "ui"), false);
});

test("ラベルは並び替え欄の「全て」と表記をそろえる", () => {
  assert.equal(UI_SCOPE_LABELS.all, "全て");
});
