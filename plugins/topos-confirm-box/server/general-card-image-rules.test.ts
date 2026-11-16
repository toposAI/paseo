import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { flushSavedComments } from "../shared/image-comments.js";

// 後戻り防止(2026-11-16): UIの最終チェック以外の画像つきカード(確認箱ask・家族返信など=ConfirmBoxView の ItemCard)が
// 画像を縦に並べ、画像コメントをその場で送っていた(UFC だけ直っていて一般カードは未対応だった)。
// 決まり: (1)カード内は画像1枚分の領域(縦に並べない・枚数表示つきの左右移動) (2)コメントは保存し、完了で1通にまとめる。
const clientDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "client");
const read = (n: string) => readFileSync(path.join(clientDir, n), "utf8");

test("一般カード: 画像を縦に並べず、ShotCarousel で現在の1枚だけ描く", () => {
  const src = read("ConfirmBoxView.tsx");
  assert.ok(!/imageSources\.map\(/.test(src), "全画像を map で並べてはならない");
  assert.ok(/<ShotCarousel[\s\S]{0,200}total=\{imageSources\.length\}/.test(src));
});

test("一般カード: 画像コメントは保存(send=save)で、sendRef で直接送らない", () => {
  const src = read("ConfirmBoxView.tsx");
  const at = src.indexOf("const lightboxComment");
  const lb = src.slice(at, src.indexOf("const reject =", at)).toString();
  assert.ok(lb.includes("imgc.send") && lb.includes("saved"), "拡大のコメントは保存モード");
  assert.ok(!lb.includes("commentSendRef"), "拡大のコメントを即送信に配線しない");
  const hook = read("use-card-image-comments.ts");
  assert.ok(/save\(at, text\)/.test(hook));
  assert.ok(!/sendRef\.current\(text\)/.test(hook));
});

test("一般カード: 完了・選択肢・回答はどれも先に1通へまとめて送る", () => {
  const src = read("ConfirmBoxView.tsx");
  const c = src
    .slice(src.indexOf("const complete = useCallback(async"), src.indexOf("const completePress"))
    .toString();
  assert.ok(c.includes("flushImages()") && c.includes("onComplete(item)"));
  assert.ok(/chooseFlushed[\s\S]{0,200}flushImages\(\)[\s\S]{0,80}onChoose/.test(src));
  assert.ok(
    /onAnswer\(item, answers\)/.test(src) &&
      /flushImages\(\)[\s\S]{0,60}onAnswer\(item, answers\)/.test(src),
  );
});

test("ImageLightbox は保存モードを受け、画像ごとに入力欄を作り直す", () => {
  const src = read("ImageLightbox.tsx");
  assert.ok(src.includes("saved={comment.saved}") && src.includes("key={index}"));
});

test("完了で、保存済みの複数画像コメントが画像ごとの印つき1通になる(2回送らない)", async () => {
  const sent: string[] = [];
  const ok = await flushSavedComments(
    async () => [
      { index: 0, text: "一枚目" },
      { index: 1, text: "二枚目" },
    ],
    async () => true,
    async (t) => (sent.push(t), true),
    (i) => `画像${i + 1}`,
  );
  assert.equal(ok, true);
  assert.equal(sent.length, 1);
  assert.ok(sent[0].includes("画像1") && sent[0].includes("一枚目"));
  assert.ok(sent[0].includes("画像2") && sent[0].includes("二枚目"));
});
