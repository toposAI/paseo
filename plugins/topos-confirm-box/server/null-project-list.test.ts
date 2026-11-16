import assert from "node:assert/strict";
import test from "node:test";
import { foldBoxEvents } from "./box.js";
import { applyVaultSource } from "./vault-decisions.js";
import { judgmentTabRows } from "../shared/contract.js";

/**
 * 2026-11-16 の試験カード(`--from-json` で投函、`project: null`)が画面の一覧に出なかった件の回帰。
 * 原因調査の結果、**一覧(判断タブ)は `project` を見ていない**ので、空 project の行でも出る。
 * ここではそれを機械的に固める(将来 project で絞り込む変更が入ったら落ちる)。
 */
const item = (over: Record<string, unknown>) => ({
  t: "item",
  id: "test-imgcard-20261116",
  ts: 1794836941754,
  key: "test-imgcard-20261116",
  judgment: true,
  project: null,
  group: null,
  priority: "normal",
  subject: "【試験】画像カード確認(あとで消します)",
  options: [{ id: "a", label: "試験なので完了でよい" }],
  ...over,
});

test("project が null の判断行は、箱の畳み込みで落ちない", () => {
  const items = foldBoxEvents([item({})]);
  assert.equal(items.size, 1);
  assert.equal(items.get("test-imgcard-20261116")?.judgment, true);
});

test("project が空文字列・未定義でも一覧(判断タブ)に出る", () => {
  for (const project of [null, "", undefined]) {
    const folded = foldBoxEvents([item({ project })]);
    const applied = applyVaultSource([...folded.values()], [], false);
    const rows = judgmentTabRows(applied.items, {
      showDone: false,
      prio: null,
      newestFirst: true,
    });
    assert.deepEqual(
      rows.map((r) => r.id),
      ["test-imgcard-20261116"],
      `project=${String(project)} の行が一覧から消えた`,
    );
  }
});

test("project が空でも画像つきの行はノートに置き換わらない", () => {
  const folded = foldBoxEvents([item({ images: [{ data: "AAAA", mimeType: "image/png" }] })]);
  const applied = applyVaultSource([...folded.values()], [], false, ["test-imgcard-20261116"], {
    "test-imgcard-20261116": "vault:j-20261116-test-imgcard-20261116",
  });
  assert.equal(applied.hidden.length, 0);
  assert.equal(applied.items.length, 1);
});
