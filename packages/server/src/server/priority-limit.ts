/**
 * 同時実行の上限つきの順番待ち。urgent は通常の待ちより先に入る(実行中の仕事は止めない)。
 * clearQueue は待っている仕事を失敗にする(黙って宙づりにしない)。
 */
// urgent が続いても、通常の待ちはこの回数に1回は進む。
const MAX_URGENT_STREAK = 4;

export function createPriorityLimit(concurrency: number) {
  interface Waiting {
    key: object;
    start: () => void;
    cancel: () => void;
  }
  const urgentQueue: Waiting[] = [];
  const normalQueue: Waiting[] = [];
  let active = 0;
  // 通常の待ちがある間に urgent を続けて始めた回数。
  let urgentStreak = 0;

  function drain(): void {
    while (active < concurrency) {
      const normalDue = urgentStreak >= MAX_URGENT_STREAK && normalQueue.length > 0;
      const urgent = normalDue ? undefined : urgentQueue.shift();
      const next = urgent ?? normalQueue.shift();
      if (!next) return;
      urgentStreak = urgent && normalQueue.length > 0 ? urgentStreak + 1 : 0;
      active += 1;
      next.start();
    }
  }

  return {
    run<T>(key: object, urgent: boolean, task: () => T | Promise<T>): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        (urgent ? urgentQueue : normalQueue).push({
          key,
          cancel: () => reject(new DOMException("Queued task was cleared", "AbortError")),
          start: () => {
            void Promise.resolve()
              .then(task)
              .then(resolve, reject)
              .finally(() => {
                active -= 1;
                drain();
              });
          },
        });
        drain();
      });
    },
    /** 待っている同じ key の仕事を取り下げる。実行中・いない key は触らない。戻り値は取り下げたか。 */
    cancel(key: object): boolean {
      const qi = normalQueue.findIndex((e) => e.key === key);
      if (qi >= 0) {
        normalQueue.splice(qi, 1)[0].cancel();
        return true;
      }
      const ui = urgentQueue.findIndex((e) => e.key === key);
      if (ui >= 0) {
        urgentQueue.splice(ui, 1)[0].cancel();
        return true;
      }
      return false;
    },
    /** 通常の列で待っている同じ key の仕事を urgent の列へ移す。 */
    promote(key: object): void {
      const index = normalQueue.findIndex((entry) => entry.key === key);
      if (index >= 0) urgentQueue.push(...normalQueue.splice(index, 1));
    },
    clearQueue(): void {
      for (const entry of [...urgentQueue.splice(0), ...normalQueue.splice(0)]) entry.cancel();
    },
    get activeCount(): number {
      return active;
    },
    get pendingCount(): number {
      return urgentQueue.length + normalQueue.length;
    },
  };
}
