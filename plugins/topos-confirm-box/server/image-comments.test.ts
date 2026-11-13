import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { batchCommentText, commentProgress, orderedComments } from "../shared/image-comments.js";
import {
  clearSentImageComments,
  dropImageComments,
  IMAGE_COMMENTS_FILE,
  listImageComments,
  setImageComment,
} from "./image-comments.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "imgcomments-"));

test("保存して取得できる(画像の並び順・別カードと混ざらない)", () => {
  const d = tmp();
  setImageComment(d, "card1", 2, "三枚目");
  setImageComment(d, "card1", 0, "一枚目");
  setImageComment(d, "card2", 0, "別カード");
  assert.deepEqual(listImageComments(d, "card1"), [
    { index: 0, text: "一枚目" },
    { index: 2, text: "三枚目" },
  ]);
  assert.deepEqual(listImageComments(d, "card2"), [{ index: 0, text: "別カード" }]);
  assert.deepEqual(listImageComments(d, "none"), []);
});

test("保存し直すと上書きでき、空にすると消える", () => {
  const d = tmp();
  setImageComment(d, "c", 1, "最初");
  setImageComment(d, "c", 1, "  書き直し  ");
  assert.deepEqual(listImageComments(d, "c"), [{ index: 1, text: "書き直し" }]);
  assert.deepEqual(setImageComment(d, "c", 1, "   "), []);
  assert.deepEqual(listImageComments(d, "c"), []);
});

test("別の呼び出し(=別端末)からも同じ内容が読める", () => {
  const d = tmp();
  setImageComment(d, "c", 0, "iPhoneで書いた");
  // ファイルから読み直す(プロセス内の状態に頼らない)
  assert.ok(fs.existsSync(path.join(d, IMAGE_COMMENTS_FILE)));
  assert.deepEqual(listImageComments(d, "c"), [{ index: 0, text: "iPhoneで書いた" }]);
});

test("送れた分だけ消し、送信中に書き直された分は残す", () => {
  const d = tmp();
  setImageComment(d, "c", 0, "A");
  setImageComment(d, "c", 1, "B");
  const sent = listImageComments(d, "c");
  setImageComment(d, "c", 1, "B2"); // 送信中に別端末で書き直し
  const left = clearSentImageComments(d, "c", sent);
  assert.deepEqual(left, [{ index: 1, text: "B2" }]);
  assert.deepEqual(clearSentImageComments(d, "c", left), []);
  assert.deepEqual(listImageComments(d, "c"), []);
});

test("壊れたファイルは空として扱い、次の保存で作り直す", () => {
  const d = tmp();
  fs.writeFileSync(path.join(d, IMAGE_COMMENTS_FILE), "{broken");
  assert.deepEqual(listImageComments(d, "c"), []);
  setImageComment(d, "c", 0, "x");
  assert.deepEqual(listImageComments(d, "c"), [{ index: 0, text: "x" }]);
});

test("index は画像の枚数未満に限り、itemId は長さ上限がある", () => {
  const d = tmp();
  assert.throws(() => setImageComment(d, "c", 3, "x", { count: 3 }));
  assert.deepEqual(setImageComment(d, "c", 2, "x", { count: 3 }), [{ index: 2, text: "x" }]);
  assert.throws(() => setImageComment(d, "a".repeat(201), 0, "x"));
  assert.throws(() => listImageComments(d, "a".repeat(201)));
});

test("完了したカードの保存は丸ごと消せる(他のカードは残る)", () => {
  const d = tmp();
  setImageComment(d, "c", 0, "A");
  setImageComment(d, "other", 0, "B");
  dropImageComments(d, "c");
  assert.deepEqual(listImageComments(d, "c"), []);
  assert.deepEqual(listImageComments(d, "other"), [{ index: 0, text: "B" }]);
  dropImageComments(d, "none"); // 無くても落ちない
});

test("壊れたファイルは上書きの前に .corrupt-* へ退避する", () => {
  const d = tmp();
  fs.writeFileSync(path.join(d, IMAGE_COMMENTS_FILE), "{broken");
  setImageComment(d, "c", 0, "x");
  const moved = fs.readdirSync(d).filter((f) => f.startsWith(`${IMAGE_COMMENTS_FILE}.corrupt-`));
  assert.equal(moved.length, 1);
  assert.equal(fs.readFileSync(path.join(d, moved[0] as string), "utf8"), "{broken");
});

test("読みも書きも itemId の前後の空白を同じに扱う", () => {
  const d = tmp();
  setImageComment(d, " c ", 0, "x");
  assert.deepEqual(listImageComments(d, "c"), [{ index: 0, text: "x" }]);
  assert.deepEqual(listImageComments(d, "  c"), [{ index: 0, text: "x" }]);
});

test("__proto__ を itemId にしても辞書を汚さない", () => {
  const d = tmp();
  setImageComment(d, "__proto__", 0, "x");
  assert.equal(({} as Record<string, unknown>).entries, undefined);
  assert.deepEqual(listImageComments(d, "__proto__"), [{ index: 0, text: "x" }]);
  assert.deepEqual(listImageComments(d, "other"), []);
});

test("画像構成の印が変わった保存は返さず、書くときに捨てる", () => {
  const d = tmp();
  setImageComment(d, "c", 0, "旧", { sig: "A" });
  assert.deepEqual(listImageComments(d, "c", "A"), [{ index: 0, text: "旧" }]);
  assert.deepEqual(listImageComments(d, "c", "B"), []);
  assert.deepEqual(setImageComment(d, "c", 1, "新", { sig: "B" }), [{ index: 1, text: "新" }]);
  assert.deepEqual(listImageComments(d, "c", "B"), [{ index: 1, text: "新" }]);
});

test("不正な入力は拒む", () => {
  const d = tmp();
  assert.throws(() => setImageComment(d, " ", 0, "x"));
  assert.throws(() => setImageComment(d, "c", -1, "x"));
});

test("完了での一括送信文: 画像順に印を付けて1通にまとめ、空なら送るものが無い", () => {
  const label = (i: number) => `画像${i + 1}`;
  assert.equal(batchCommentText([], label), null);
  assert.equal(batchCommentText([{ index: 0, text: "  " }], label), null);
  const text = batchCommentText(
    [
      { index: 2, text: "三" },
      { index: 0, text: "一" },
    ],
    label,
  );
  assert.ok(text);
  const parts = text.split("\n\n");
  assert.equal(parts.length, 2);
  assert.ok(parts[0]?.includes("【画像1へのコメント】一"));
  assert.ok(parts[1]?.includes("【画像3へのコメント】三"));
  assert.deepEqual(
    orderedComments([
      { index: 3, text: "d" },
      { index: 1, text: "b" },
    ]).map((c) => c.index),
    [1, 3],
  );
});

test("進み具合の1行", () => {
  assert.equal(commentProgress(2, 5), "コメント 2/5 枚");
  assert.equal(commentProgress(0, 5), null);
  assert.equal(commentProgress(1, 0), null);
});

test("drop は画像構成の印が違う保存を残す", () => {
  const d = tmp();
  setImageComment(d, "c", 0, "A", { count: 2, sig: "s1" });
  dropImageComments(d, "c", "s2");
  assert.deepEqual(listImageComments(d, "c"), [{ index: 0, text: "A" }]);
  dropImageComments(d, "c", "s1");
  assert.deepEqual(listImageComments(d, "c"), []);
});

test("flushSavedComments: 消し損ねた後の再実行で同じ文を送らず、消し直す", async () => {
  const { flushSavedComments } = await import("../shared/image-comments.js");
  const fresh = [{ index: 0, text: "X" }];
  const sent: string[] = [];
  let clearOk = false;
  const cleared: number[] = [];
  const already = new Set<string>();
  const run = () =>
    flushSavedComments(
      async () => fresh,
      async (s) => {
        cleared.push(s.length);
        return clearOk;
      },
      async (t) => (sent.push(t), true),
      (i) => `画像${i}`,
      already,
    );
  assert.equal(await run(), true);
  assert.equal(sent.length, 1);
  clearOk = true;
  assert.equal(await run(), true);
  assert.equal(sent.length, 1, "同じ文を二度送らない");
  assert.equal(cleared.length, 2, "消し直す");
});

test("flushSavedComments: 取れなければ失敗、空なら送らず成功", async () => {
  const { flushSavedComments } = await import("../shared/image-comments.js");
  let n = 0;
  const send = async () => (n++, true);
  const clear = async () => true;
  assert.equal(
    await flushSavedComments(
      async () => null,
      clear,
      send,
      () => "",
    ),
    false,
  );
  assert.equal(
    await flushSavedComments(
      async () => [],
      clear,
      send,
      () => "",
    ),
    true,
  );
  assert.equal(n, 0);
});
