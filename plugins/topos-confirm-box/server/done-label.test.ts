import { strict as assert } from "node:assert";
import test from "node:test";
import { doneLabel, IMAGE_COMMENT_SENT_NOTE } from "../shared/done-label.js";

test("コメントが無いときは「完了」のまま", () => {
  assert.equal(doneLabel(0), "完了");
  assert.equal(doneLabel(0, "✓ "), "✓ 完了");
});

test("コメントが1件以上あるときだけ「完了(コメントを送る)」", () => {
  assert.equal(doneLabel(1), "完了(コメントを送る)");
  assert.equal(doneLabel(3, "✓ "), "✓ 完了(コメントを送る)");
});

test("画像コメントを送った後の常時表示の文言", () => {
  assert.equal(IMAGE_COMMENT_SENT_NOTE, "送りました(返事は付きません)");
});
