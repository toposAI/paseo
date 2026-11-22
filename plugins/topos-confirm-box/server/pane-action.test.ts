/**
 * 一覧から消えたカードの欄をどうするか(2026-11-22 出口レビュー指摘1・8)。
 *
 * 判定の軸は箱の答え `hidden` だけ。一覧の遅れ・初回読み込み中に閉じたり送信を止めたりしない。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { paneAction } from "../shared/pane-action.js";

describe("取り下げの判定(箱の答えだけを見る)", () => {
  it("hidden が無い(一覧の遅れ・読み込み中)なら何もしない", () => {
    assert.deepEqual(paneAction({}), { kind: "keep" });
    assert.deepEqual(paneAction({ hidden: false }), { kind: "keep" });
  });

  it("取り下げ済みで代わりがあれば、代わりを開く", () => {
    assert.deepEqual(paneAction({ hidden: true, replacedBy: "new1" }), {
      kind: "open",
      id: "new1",
    });
  });

  it("取り下げ済みで代わりが無ければ、欄を閉じる", () => {
    assert.deepEqual(paneAction({ hidden: true }), { kind: "close" });
    assert.deepEqual(paneAction({ hidden: true, replacedBy: "" }), { kind: "close" });
  });

  it("hidden が無いのに replacedBy だけ来ても開き直さない(軸は hidden)", () => {
    assert.deepEqual(paneAction({ replacedBy: "new1" }), { kind: "keep" });
  });
});
