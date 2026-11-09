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
  input: z.object({ itemId: z.string(), sig: z.string().optional() }),
  output: listOut,
});

/** カードが完了/閉じたときにそのカードの保存を丸ごと消す(消せなくても完了は止めない)。 */
export const imageCommentsDropRpc = defineRpc({
  name: "topos.confirmbox.imagecomments.drop",
  input: z.object({ itemId: z.string(), sig: z.string().optional() }),
  output: z.object({ ok: z.boolean(), message: z.string().optional() }),
});

/** 画像構成の印(枚数+各キャプション+種類)。保存の取り違え(画像の並びが変わった)の検知用。 */
export function imageSetSignature(count: number, captions: readonly string[]): string {
  const src = `${count}|${captions.join("\u0001")}`;
  let h = 5381;
  for (let i = 0; i < src.length; i++) h = ((h * 33) ^ src.charCodeAt(i)) >>> 0;
  return `${count}:${h.toString(16)}`;
}

/** 1枚分を保存する。text が空(空白のみ含む)ならその画像の保存を消す。返すのは保存後の全件。 */
export const imageCommentsSetRpc = defineRpc({
  name: "topos.confirmbox.imagecomments.set",
  input: z.object({
    itemId: z.string(),
    index: z.number().int().min(0),
    text: z.string(),
    /** そのカードの画像枚数(index の上限検証用)と画像構成の印。 */
    count: z.number().int().min(1).optional(),
    sig: z.string().optional(),
  }),
  output: listOut,
});

/**
 * まとめ送信できた分を消す。`sent` に挙げた(index, text)が**いまも同じ文のもの**だけ消す
 * (送信中に別端末で書き直された分を消さないため)。返すのは消した後の全件。
 */
export const imageCommentsClearRpc = defineRpc({
  name: "topos.confirmbox.imagecomments.clear",
  input: z.object({
    itemId: z.string(),
    sent: z.array(ImageCommentSchema),
    sig: z.string().optional(),
  }),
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

/**
 * サーバーに保存されたコメントを、その時点の値で1通にまとめて送る(空なら送るものが無いので成功扱い)。
 * 取れない・送れないときは false を返し、保存は消さずに残す(呼び出し側は閉じない)。送れたら送った分だけ消す。
 * 保存を正にするため、画面の写しではなく取り直した値を使う(別端末で書き直した分も入る)。
 */
export async function flushSavedComments(
  fetchFresh: () => Promise<ImageComment[] | null>,
  clearSent: (sent: readonly ImageComment[]) => Promise<boolean>,
  send: ((text: string) => Promise<boolean>) | null,
  labelOf: (index: number) => string,
  /** 送信済みだが消し損ねた分の印(`index\0本文`)。次回は送らず、消し直すだけにする。 */
  alreadySent: Set<string> = new Set(),
): Promise<boolean> {
  const fresh = await fetchFresh();
  if (fresh === null) return false;
  const keyOf = (c: ImageComment) => `${c.index}\u0000${c.text.trim()}`;
  const toSend = fresh.filter((c) => !alreadySent.has(keyOf(c)));
  const text = batchCommentText(toSend, labelOf);
  if (text === null) {
    // 送るものは無い。前回消し損ねた分があれば消し直す(失敗してもまた次回)。
    const leftover = fresh;
    if (leftover.length > 0 && (await clearSent(leftover))) alreadySent.clear();
    return true;
  }
  if (!send || !(await send(text))) return false;
  // 送れた。消し損ねたら送信済みの印を残し、次回同じ文を二度送らない(消し直しは次回また試す)。
  if (!(await clearSent(fresh))) for (const c of toSend) alreadySent.add(keyOf(c));
  else alreadySent.clear();
  return true;
}
