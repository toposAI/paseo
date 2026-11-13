import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// 出口レビュー指摘(中4・中5・中6):
// - OK / 次へ でカードを離れるときも、溜めた画像コメントを捨てずに先に1回まとめて送る
// - 送れない環境で「完了」が永久に失敗して閉じられなくならないよう、失敗時だけ逃げ道を出す
// - カードがアンマウントされても溜めを失わないよう、溜めはモジュールスコープの Map に置く
//
// 実行時に React を動かす基盤が無いので、既存の ui-card-manual-done.test.ts と同じソース検査で確かめる。

const clientDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "client");
const read = (name: string) => readFileSync(path.join(clientDir, name), "utf8");

function block(source: string, startMarker: string, endMarker: string): string {
  const start = source.indexOf(startMarker);
  assert.ok(start >= 0, `${startMarker} が見つからない`);
  const end = source.indexOf(endMarker, start);
  assert.ok(end > start, `${endMarker} が見つからない`);
  return source.slice(start, end);
}

// 整形や改名で落ちないよう、`if (!(await flushPending())) return;` の完全一致では見ない。
// 「flushPending( が after より前に出る」出現順と、「その間に return がある(送れなければ止める)」で見る。
function assertFlushesFirst(handler: string, after: string): void {
  const flush = handler.indexOf("flushPending(");
  assert.ok(flush >= 0, "共通の送信関数 flushPending を通っていない");
  const proceed = handler.indexOf(after);
  assert.ok(proceed >= 0, `${after} が見つからない`);
  assert.ok(flush < proceed, `${after} より前にまとめ送信を行う(溜めを取りこぼさない)`);
  assert.match(
    handler.slice(flush, proceed),
    /flushPending\(\)[\s\S]*\breturn\b/,
    "送れなければ元の動作をせず止める",
  );
}

test("OK は溜めた画像コメントを先に送り、成功してから OK にする", () => {
  const card = read("UiFinalCheckCard.tsx");
  const handler = block(card, "const ok = useCallback(", "const next = useCallback");
  assertFlushesFirst(handler, "onChoose(");
  assert.match(card, /onPress=\{ok\}/, "OKボタンがこの処理を呼ぶ");
});

test("次へ も溜めた画像コメントを先に送り、成功してから次へ進む", () => {
  const card = read("UiFinalCheckCard.tsx");
  const handler = block(card, "const next = useCallback(", "const discardAndDone = useCallback");
  assertFlushesFirst(handler, "onSkip(");
  assert.match(card, /onPress=\{next\}/, "次へボタンがこの処理を呼ぶ");
});

// 出口レビュー2巡目 低2: 完了(done)も flushPending を通ることを見ていなかった
// (ui-card-manual-done.test.ts は onPress={done} の存在しか見ていない)。
test("完了も溜めた画像コメントを先に送り、成功してから閉じる", () => {
  const card = read("UiFinalCheckCard.tsx");
  const handler = block(card, "const done = useCallback(", "const header = useCallback");
  assertFlushesFirst(handler, "onDone(");
  assert.match(card, /onPress=\{done\}/, "完了ボタンがこの処理を呼ぶ");
});

test("まとめ送信はサーバーの保存を取り直して送り、送れた分だけ消す", () => {
  const card = read("UiFinalCheckCard.tsx");
  const handler = block(card, "const flushPending = useCallback(", "const ok = useCallback");
  assert.match(handler, /flushSavedComments\(\s*refresh,\s*clearSent,/, "取り直しと消す操作を渡す");
  const fn = readFileSync(path.join(clientDir, "..", "shared", "image-comments.ts"), "utf8");
  const fetchAt = fn.indexOf("fetchFresh()");
  const sendAt = fn.indexOf("send(text)");
  const clearAt = fn.indexOf("clearSent(fresh)");
  assert.ok(fetchAt >= 0 && sendAt > fetchAt && clearAt > sendAt, "取得 → 送信 → 消す の順");
  assert.match(fn, /fresh === null\) return false/, "取れなければ送らず失敗にする");
  assert.match(fn, /text === null\) \{[\s\S]*?return true;/, "送るものが無ければ送らず成功");
  assert.match(fn, /alreadySent\.add/, "消し損ねたら送信済みの印を残して二重送信しない");
  assert.doesNotMatch(card, /pendingByItem|prunePending|addPending/, "端末内の溜めを残さない");
});

test("画像コメントの入力は送信ではなくサーバーへの保存で、保存済みを開き直せる", () => {
  const card = read("UiFinalCheckCard.tsx");
  const hook = block(card, "function useZoomComment(", "export function UiFinalCheckCard(");
  assert.match(hook, /save\(at, text\)/, "拡大している画像の番号で保存する");
  assert.match(card, /saved=\{zoomSaved\}/, "ビューアへ保存済みの本文を渡す");
  assert.match(hook, /clear: \(\) => save\(at, ""\)/, "消すのは空で保存");
  assert.match(card, /void refresh\(\)/, "拡大を開くたびサーバーの値を取り直す");
  assert.match(card, /commentProgress\(count, total\)/, "カードに進み具合を出す");
  const view = read("ConfirmBoxView.tsx");
  assert.doesNotMatch(view, /prunePending/, "端末内の溜めの掃除は不要");
  const dock = read("ImageCommentDock.tsx");
  assert.match(
    dock,
    /saved \? t : imageCommentText\(label, t\)/,
    "保存は印なしの本文、印は一括送信で付く",
  );
  assert.match(dock, /✓ 保存済み/, "保存済みの印を出す");
});

test("送れないときだけ「コメントを送らずに完了」の逃げ道を出し、押すと onDone で閉じる", () => {
  const card = read("UiFinalCheckCard.tsx");
  const label = card.indexOf("コメントを送らずに完了");
  assert.ok(label >= 0, "逃げ道のボタンが無い");
  // 普段は見せない: ボタンは flushFailed の条件の中だけに出す。
  const before = card.slice(Math.max(0, label - 400), label);
  assert.match(before, /flushFailed \? \(/, "失敗したときだけ出す(普段は見せない)");
  assert.match(
    card,
    /onDiscard=\{discardAndDone\}|onPress=\{discardAndDone\}/,
    "逃げ道のボタンが捨てて閉じる処理を呼ぶ",
  );
  const handler = block(card, "const discardAndDone = useCallback(", "const header = useCallback");
  assert.match(handler, /void drop\(\)/, "押したら保存を消す");
  assert.match(handler, /onDone\(item\)/, "押したらカードを閉じる");
});
