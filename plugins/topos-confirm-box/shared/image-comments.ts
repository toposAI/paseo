/**
 * 画像ごとのコメントの「保存」の RPC 契約(2026-11-09 ユーザー決定)。
 * iPhone で見て Mac で見ると意見が変わるので、保存は端末ではなくデーモン側の1ファイル
 * (箱ディレクトリの `image_comments.json`)に置き、どの端末から開いても同じものが見える。
 * 保存しただけでは投函元へ送らない。カードの「完了」で、その時点の保存分を1通にまとめて送る。
 *
 * Node/React のどちらのAPIも使わない(両ランタイムが import する)。
 */
import { z } from "zod";
import { defineRpc } from "@getpaseo/plugin";
import { imageCommentText } from "./card-pane.js";

/** 1枚の画像への保存済みコメント。index は画像の並び(0始まり)。text は印を付ける前の本文。 */
export const ImageCommentSchema = z.object({ index: z.number().int().min(0), text: z.string() });
export type ImageComment = z.infer<typeof ImageCommentSchema>;

const listOut = z.object({
  ok: z.boolean(),
  message: z.string().optional(),
  /** 画像の並び順(index 昇順)。 */
  comments: z.array(ImageCommentSchema),
});

export const imageCommentsGetRpc = defineRpc({
  name: "topos.confirmbox.imagecomments.get",
  input: z.object({ itemId: z.string() }),
  output: listOut,
});

/** 1枚分を保存する。text が空(空白のみ含む)ならその画像の保存を消す。返すのは保存後の全件。 */
export const imageCommentsSetRpc = defineRpc({
  name: "topos.confirmbox.imagecomments.set",
  input: z.object({ itemId: z.string(), index: z.number().int().min(0), text: z.string() }),
  output: listOut,
});

/**
 * まとめ送信できた分を消す。`sent` に挙げた(index, text)が**いまも同じ文のもの**だけ消す
 * (送信中に別端末で書き直された分を消さないため)。返すのは消した後の全件。
 */
export const imageCommentsClearRpc = defineRpc({
  name: "topos.confirmbox.imagecomments.clear",
  input: z.object({ itemId: z.string(), sent: z.array(ImageCommentSchema) }),
  output: listOut,
});

/** 保存済みコメントを画像の並び順にし、空の本文を除く(1通にまとめる素材)。 */
export function orderedComments(comments: readonly ImageComment[]): ImageComment[] {
  return [...comments].sort((a, b) => a.index - b.index).filter((c) => c.text.trim() !== "");
}

/** カードの進み具合の1行(「コメント 2/5 枚」)。保存が無ければ null。 */
export function commentProgress(saved: number, total: number): string | null {
  if (saved <= 0 || total <= 0) return null;
  return `コメント ${saved}/${total} 枚`;
}

/** 保存済みコメントを、画像ごとの印(imageCommentText)付きで1通にまとめる。空なら null。 */
export function batchCommentText(
  comments: readonly ImageComment[],
  labelOf: (index: number) => string,
): string | null {
  const ordered = orderedComments(comments);
  if (ordered.length === 0) return null;
  return ordered.map((c) => imageCommentText(labelOf(c.index), c.text)).join("\n\n");
}
