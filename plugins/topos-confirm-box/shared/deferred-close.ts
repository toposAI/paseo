/**
 * 「完了」「却下」を押してから台帳へ書くまでの猶予(元に戻す用)。小さな状態機械で、
 * タイマーを差し替えられるので画面なしで試験できる。
 *
 * 押した瞬間はカードを「元に戻す」行へ置き換えるだけで、台帳へは書かない。猶予が切れたら commit を呼ぶ。
 * 猶予中に戻せば何も書かれない。画面を離れるとき(flushAll)は戻せなくなるので、その場で書く。
 */
export const UNDO_MS = 6000;

export interface CloserTimers {
  set: (fn: () => void, ms: number) => unknown;
  clear: (handle: unknown) => void;
}

const REAL_TIMERS: CloserTimers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

export interface DeferredCloser<T> {
  /** 猶予つきで閉じる。同じ id を二重に積まない(2回目は無視)。 */
  schedule: (id: string, payload: T) => boolean;
  /** 猶予中なら取り消して true。もう書いた/積んでいなければ false。 */
  undo: (id: string) => boolean;
  /** 猶予を待たずに全部書く(画面を離れるとき)。 */
  flushAll: () => void;
  has: (id: string) => boolean;
  /** いま猶予中の id(画面が「元に戻す」行を出す相手)。 */
  ids: () => string[];
}

export function createDeferredCloser<T>(
  commit: (id: string, payload: T) => void,
  onChange: () => void,
  ms: number = UNDO_MS,
  timers: CloserTimers = REAL_TIMERS,
): DeferredCloser<T> {
  const waiting = new Map<string, { payload: T; handle: unknown }>();
  const fire = (id: string) => {
    const w = waiting.get(id);
    if (!w) return;
    waiting.delete(id);
    onChange();
    commit(id, w.payload);
  };
  return {
    schedule(id, payload) {
      if (waiting.has(id)) return false;
      waiting.set(id, { payload, handle: timers.set(() => fire(id), ms) });
      onChange();
      return true;
    },
    undo(id) {
      const w = waiting.get(id);
      if (!w) return false;
      timers.clear(w.handle);
      waiting.delete(id);
      onChange();
      return true;
    },
    flushAll() {
      for (const [id, w] of Array.from(waiting)) {
        timers.clear(w.handle);
        fire(id);
      }
    },
    has: (id) => waiting.has(id),
    ids: () => Array.from(waiting.keys()),
  };
}

/** 閉じる種類。どちらもコメントは要らず、台帳には決まった理由文が付く。 */
export type CloseKind = "done" | "reject";
export const DONE_REASON = "完了";
export const REJECT_NO_COMMENT_REASON = "却下(コメントなし)";
/** UIカードの「却下(出し直して)」の理由文。却下は承認ではなく、出し直しが要るという意味(2026-11-24 ui-7586241cb2)。 */
export const REJECT_REDO_REASON = "出し直して";
/**
 * コメント(または出し直す旨の返信)が付いたあとに、選択肢を選ばず「完了」で閉じたときの回答文。
 * 承認と読まれないよう「承認ではない」と明記する。`antigravity/utils/judgment_notes.py` の同名定数と同じ文。
 * 台帳の決定行の `reason` は従来どおり「完了」のまま(既存の読み手が完全一致で見る)。
 */
export const DONE_COMMENTED_REASON =
  "完了。承認ではない(選択肢を選ばずに閉じた。コメントあり)。直してから新しいカードで再確認";
/** 決定行の `close_kind`。読み手(Python)が「完了」と「却下」「コメント後の完了」を区別するための印。 */
export type CloseKindMark = "done_commented" | "reject";

/** 閉じる種類ごとの台帳の理由文。UIカードの却下だけ「出し直して」(承認ではない)にする。 */
export function closeReason(kind: CloseKind, isUiCard: boolean): string {
  if (kind === "done") return DONE_REASON;
  return isUiCard ? REJECT_REDO_REASON : REJECT_NO_COMMENT_REASON;
}
