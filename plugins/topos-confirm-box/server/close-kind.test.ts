import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { appendDecision } from "./box.js";
import { cardHasCommentOrRedoReply, resetBoxRowsCache } from "./cardchat.js";

function tmpBox(rows: object[]): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "closekind-"));
  fs.writeFileSync(
    path.join(dir, "events-202611.jsonl"),
    rows.map((r) => JSON.stringify(r)).join("\n") + "\n",
  );
  resetBoxRowsCache();
  return dir;
}

test("コメント(chat)が付いたカードは「コメントあり」", () => {
  const dir = tmpBox([{ t: "chat", id: "c1", key: "k1", ts: 1, question: "ぜんぜんダメ" }]);
  assert.equal(cardHasCommentOrRedoReply(dir, { id: "c1", key: "k1" }), true);
  assert.equal(cardHasCommentOrRedoReply(dir, { id: "c2", key: "k2" }), false);
});

test("受領(ack)だけ・無関係な返信ではコメントありにならない", () => {
  const dir = tmpBox([
    { t: "reply", id: "c1", key: "k1", ts: 1, by: "ack", text: "受け取りました。出し直します" },
    { t: "reply", id: "c1", key: "k1", ts: 2, by: "coordinator", text: "了解しました" },
  ]);
  assert.equal(cardHasCommentOrRedoReply(dir, { id: "c1", key: "k1" }), false);
});

test("投函元の「出し直します」の返信はコメントあり扱い", () => {
  const dir = tmpBox([
    {
      t: "reply",
      id: "c1",
      key: "k1",
      ts: 2,
      by: "coordinator",
      text: "作り直して新しいカードを出します",
    },
  ]);
  assert.equal(cardHasCommentOrRedoReply(dir, { id: "c1", key: "k1" }), true);
});

test("決定行へ close_kind が残る(選択肢を選んだ回には付かない)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "closekind-dec-"));
  const base = {
    key: "k",
    chosen: null,
    recommended: null,
    depth: "d",
    reason: "完了",
    source: "t",
  };
  appendDecision(dir, { ...base, closeKind: "done_commented" });
  appendDecision(dir, { ...base, chosen: "a" });
  appendDecision(dir, { ...base, chosen: "__reject", reason: "出し直して", closeKind: "reject" });
  const rows = fs
    .readFileSync(path.join(dir, "pending_user_decisions.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  assert.equal(rows[0].close_kind, "done_commented");
  assert.equal(rows[0].reason, "完了");
  assert.equal("close_kind" in rows[1], false);
  assert.equal(rows[2].close_kind, "reject");
});
