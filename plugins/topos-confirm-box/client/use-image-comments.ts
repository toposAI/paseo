/**
 * 画像ごとのコメントの保存(サーバー側が正。2026-11-09 ユーザー決定)。
 * iPhone と Mac のどちらから開いても同じものが見えるよう、端末内には持たない。ここは表示用の写しで、
 * 開くたび・保存のたびにサーバーの値で置き換える。送信(完了)では写しではなくサーバーの値を取り直して使う。
 */
import { useCallback, useEffect, useState } from "react";
import { useRpc } from "@getpaseo/plugin/client";
import {
  imageCommentsClearRpc,
  imageCommentsGetRpc,
  imageCommentsSetRpc,
} from "../shared/image-comments.js";
import type { ImageComment } from "../shared/image-comments.js";

const NONE: ImageComment[] = [];

export interface ImageComments {
  /** サーバーに保存されている分の写し(画像の並び順)。 */
  saved: ImageComment[];
  /** サーバーの値を取り直して写しを更新する。取れなければ null(写しはそのまま)。 */
  refresh: () => Promise<ImageComment[] | null>;
  /** 1枚分を保存する(空なら消す)。保存できたら true。 */
  save: (index: number, text: string) => Promise<boolean>;
  /** まとめ送信できた分だけを消す。消せなければ false(送信自体は済んでいる)。 */
  clearSent: (sent: readonly ImageComment[]) => Promise<boolean>;
}

export function useImageComments(itemId: string, enabled: boolean): ImageComments {
  const getRpc = useRpc(imageCommentsGetRpc);
  const setRpc = useRpc(imageCommentsSetRpc);
  const clearRpc = useRpc(imageCommentsClearRpc);
  const [saved, setSaved] = useState<ImageComment[]>(NONE);
  const refresh = useCallback(async () => {
    try {
      const r = await getRpc({ itemId });
      if (!r.ok) return null;
      setSaved(r.comments);
      return r.comments;
    } catch {
      return null;
    }
  }, [getRpc, itemId]);
  useEffect(() => {
    if (enabled) void refresh();
  }, [enabled, refresh]);
  const save = useCallback(
    async (index: number, text: string) => {
      try {
        const r = await setRpc({ itemId, index, text });
        if (!r.ok) return false;
        setSaved(r.comments);
        return true;
      } catch {
        return false;
      }
    },
    [setRpc, itemId],
  );
  const clearSent = useCallback(
    async (sent: readonly ImageComment[]) => {
      try {
        const r = await clearRpc({ itemId, sent: [...sent] });
        if (!r.ok) return false;
        setSaved(r.comments);
        return true;
      } catch {
        return false;
      }
    },
    [clearRpc, itemId],
  );
  return { saved, refresh, save, clearSent };
}
