/**
 * 一般カード(UIの最終チェック以外の画像つきカード。家族返信など)の画像コメント。
 * UIの最終チェックと同じ決まり(2026-11-08/09 ユーザー決定): 画像へのコメントはその場で送らずサーバーへ保存し、
 * 「完了」(や選択肢)でカードを離れるとき、保存分を画像ごとの印つきで1通にまとめて送る。
 * 送れなければ保存は残し、カードも閉じない。
 */
import { useCallback, useMemo, useRef, useState } from "react";
import { flushSavedComments } from "../shared/image-comments.js";
import { useImageComments } from "./use-image-comments.js";
import type { SavedComment } from "./ImageCommentDock.js";

interface Item {
  id: string;
  images?: readonly unknown[];
  imageCaptions?: readonly string[];
}

export function captionOf(item: Pick<Item, "imageCaptions">, index: number): string {
  return item.imageCaptions?.[index] ?? `${index + 1}枚目の画像`;
}

export function useCardImageComments(
  item: Item,
  sendRef: { current: ((text: string) => Promise<boolean>) | null },
  zoom: number | null,
) {
  const enabled = (item.images?.length ?? 0) > 0;
  const comments = useImageComments(item, enabled);
  const { refresh, clearSent, drop, save, saved: all } = comments;
  const sentButKept = useRef(new Set<string>());
  const flushingRef = useRef(false);
  const [flushing, setFlushing] = useState(false);
  const [flushFailed, setFlushFailed] = useState(false);
  /** 送り終えた画像の番号(画像の下に「送りました」を出し続ける)。 */
  const [sentIdx, setSentIdx] = useState<number[]>([]);
  /** 保存分を1通にまとめて送る。保存が無ければ何も送らず true。送れなければ false(保存は残す)。 */
  const flush = useCallback(async (): Promise<boolean> => {
    if (!enabled) return true;
    if (flushingRef.current) return false;
    flushingRef.current = true;
    setFlushing(true);
    let sent = false;
    try {
      sent = await flushSavedComments(
        refresh,
        clearSent,
        sendRef.current,
        (i) => captionOf(item, i),
        sentButKept.current,
      );
    } finally {
      flushingRef.current = false;
      setFlushing(false);
    }
    setFlushFailed(!sent);
    if (sent && all.length > 0)
      setSentIdx((cur) => [...new Set([...cur, ...all.map((c) => c.index)])]);
    return sent;
  }, [enabled, refresh, clearSent, sendRef, item, all]);
  const at = zoom ?? 0;
  const send = useCallback(
    async (text: string) => {
      const stored = await save(at, text);
      if (stored) setFlushFailed(false);
      return stored;
    },
    [save, at],
  );
  const savedAt = useMemo<SavedComment>(
    () => ({
      text: all.find((c) => c.index === at)?.text ?? null,
      clear: () => save(at, ""),
    }),
    [all, at, save],
  );
  return { comments, flush, drop, flushing, flushFailed, send, savedAt, sentIdx };
}
