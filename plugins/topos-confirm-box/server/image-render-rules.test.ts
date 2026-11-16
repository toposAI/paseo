import { strict as assert } from "node:assert";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// 後戻り防止(2026-11-16 ユーザー「また画像1枚ずつだし、コメントは1件ずつ飛ぶ」): 画像を描く部品と
// 画像コメントの送り方を静的に固定する。(1) 画像を直接描く(<Image)のは共通の1枚表示部品と、
// コメントを持たない一覧・添付の小部品だけ。カード系は必ず共通部品(CardShot/ZoomableImage/ImageLightbox)を通す。
// (2) 画像コメント入力欄(ImageCommentDock)は保存経路(saved 必須)だけ。直接送信の配線を作らない。
const clientDir = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "client"
);

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = path.join(dir, n);
    if (statSync(p).isDirectory()) return walk(p);
    return /\.tsx?$/.test(n) ? [p] : [];
  });
}
const files = walk(clientDir).map(
  (p) => [path.relative(clientDir, p), readFileSync(p, "utf8")] as const
);
const read = (n: string) => files.find(([f]) => f === n)?.[1] ?? "";

/** 画像を <Image で直接描いてよいファイルと理由。ここに無いファイルが <Image を持ったら落ちる。 */
const IMAGE_ALLOWED: Record<string, string> = {
  "CardShot.tsx": "カードの1枚表示の共通部品",
  "ZoomableImage.tsx": "拡大表示の共通部品",
  "ImageLightbox.tsx": "拡大ビューアの共通部品",
  "BugReportsView.tsx": "バグ報告の添付1枚(コメント無し、拡大は ImageLightbox)",
  "ReportsView.tsx": "報告書内の画像(コメント無し・カードではない)",
  "shared-projects/Attachments.tsx":
    "共有プロジェクトの添付サムネ(コメント無し)",
  "shared-projects/ThreadPane.tsx": "共有プロジェクトの拡大(コメント無し)",
  "shared-projects/Composer.tsx": "入力欄の添付プレビュー(コメント無し)",
};

test("画像を <Image で直接描くファイルは許可表のものだけ(新しい描画部品を勝手に作らない)", () => {
  const found = files.filter(([, s]) => /<Image\b/.test(s)).map(([f]) => f);
  const extra = found.filter((f) => !(f in IMAGE_ALLOWED));
  assert.deepEqual(
    extra,
    [],
    `許可表に無い画像描画: ${extra.join(
      ", "
    )}。共通部品(CardShot/ImageLightbox)を使うか、表へ理由つきで足す`
  );
});

test("カード(ConfirmBoxView/UiFinalCheckCard)は画像を自前で描かず、共通部品と1枚表示のスワイプを通す", () => {
  for (const f of ["ConfirmBoxView.tsx", "UiFinalCheckCard.tsx"]) {
    const s = read(f);
    assert.ok(!/<Image\b/.test(s), `${f} が <Image を直接描いている`);
    assert.ok(
      !/(images|imageSources|sources)\.map\(/.test(s),
      `${f} が全画像を縦に並べている`
    );
    assert.ok(
      s.includes("<ShotCarousel") && s.includes("<CardShot"),
      `${f} は ShotCarousel+CardShot で1枚ずつ`
    );
    assert.ok(
      s.includes("ImageLightbox") || s.includes("ZoomableImage"),
      `${f} は拡大に共通部品を使う`
    );
  }
});

test("ImageCommentDock は saved(保存経路)必須で、呼ぶのは UFC と ImageLightbox だけ", () => {
  const users = files
    .filter(
      ([f, s]) => f !== "ImageCommentDock.tsx" && /<ImageCommentDock\b/.test(s)
    )
    .map(([f]) => f);
  assert.deepEqual(users.sort(), ["ImageLightbox.tsx", "UiFinalCheckCard.tsx"]);
  assert.ok(
    /\n\s*saved: SavedComment;/.test(read("ImageCommentDock.tsx")),
    "Dock の saved は必須"
  );
  assert.ok(
    /\n\s*saved: SavedComment;/.test(read("ImageLightbox.tsx")),
    "Lightbox の comment.saved は必須"
  );
  for (const [f, s] of files) {
    for (const m of s.matchAll(/<ImageCommentDock\b[\s\S]*?\/>/g)) {
      assert.ok(
        /\bsaved=/.test(m[0]),
        `${f}: <ImageCommentDock に saved= が無い(即送信になる)`
      );
    }
  }
});

test("画像コメント文(imageCommentText)を組み立てるのは Dock の保存無し分岐とまとめ送信だけ、sendRef を Dock に渡さない", () => {
  const dock = read("ImageCommentDock.tsx");
  assert.ok(/send\(saved \? t : imageCommentText/.test(dock));
  for (const [f, s] of files) {
    if (f === "ImageCommentDock.tsx") continue;
    assert.ok(
      !/imageCommentText\(/.test(
        s.replace(/export \{ imageCommentText \}[^\n]*/, "")
      ),
      `${f} が画像コメントを自前で組み立てている`
    );
    for (const m of s.matchAll(/<ImageCommentDock\b[\s\S]*?\/>/g)) {
      assert.ok(
        !/sendRef/.test(m[0]),
        `${f}: Dock に sendRef を渡している(直接送信)`
      );
    }
  }
  // 一般カード: sendRef は完了時のまとめ送信(flush)と会話部品への受け渡し以外に使わない。
  const hook = read("use-card-image-comments.ts");
  assert.equal(
    [...hook.matchAll(/sendRef\.current/g)].length,
    1,
    "フック内の sendRef.current は flush の1箇所だけ"
  );
  assert.ok(/flushSavedComments\([\s\S]{0,120}sendRef\.current/.test(hook));
});
