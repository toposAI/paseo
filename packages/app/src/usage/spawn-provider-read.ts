/**
 * サイドバーの「子スレ: …」の読み取り状態(純粋関数と読み直しの繰り返し)。返事待ちと一時の失敗は
 * 「確認中」にして数秒後に読み直し、続けて失敗したときだけ「読めない」にする(失敗は隠さない)。
 */
export const REFRESH_MS = 60_000;
export const RETRY_MS = 3_000;
export const FAILURES_UNTIL_UNREADABLE = 3;
/** サーバー側の時間切れ(30秒)より少し長く待つ。返事が来ない読み取りも失敗に数える。 */
export const READ_TIMEOUT_MS = 35_000;

export const CHECKING_LINE = "子スレ: 確認中";
export const UNREADABLE_LINE = "子スレ: 読めない";

export interface SpawnReadState<T> {
  /** 最後の返事。例外で終わった読み取りは null(古い起動先を「読めた値」に見せない)。 */
  value: T | null;
  failures: number;
}

export const INITIAL_SPAWN_READ: SpawnReadState<never> = { value: null, failures: 0 };

/** 返事1件(null = 例外・時間切れ)を状態へ足す。`ok: false` の返事も失敗に数える。 */
export function nextSpawnRead<T extends { ok: boolean }>(
  state: SpawnReadState<T>,
  value: T | null,
): SpawnReadState<T> {
  return { value, failures: value?.ok ? 0 : state.failures + 1 };
}

export type SpawnReadStatus = "checking" | "ready" | "unreadable";

export function spawnReadStatus(state: SpawnReadState<{ ok: boolean }>): SpawnReadStatus {
  if (state.failures >= FAILURES_UNTIL_UNREADABLE) return "unreadable";
  return state.value?.ok ? "ready" : "checking";
}

export function spawnReadDelay(state: SpawnReadState<unknown>): number {
  const retrying = state.failures > 0 && state.failures < FAILURES_UNTIL_UNREADABLE;
  return retrying ? RETRY_MS : REFRESH_MS;
}

/**
 * 読む→結果を渡す→返ってきた間隔だけ待つ、を繰り返す(前の読み取りが終わるまで次を出さない)。
 * 戻り値で止める。止めた後に届いた返事は捨てる。
 */
export function pollSpawnProvider<T>(
  read: () => Promise<T>,
  onResult: (value: T | null) => number,
): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // 返事の形が壊れていて処理が投げても、失敗に数えて読み直しを続ける(黙って止まらない)。
  const handle = (value: T | null): number => {
    try {
      return onResult(value);
    } catch (error) {
      console.warn("spawn provider: unusable answer", error);
      return value === null ? RETRY_MS : handle(null);
    }
  };
  const tick = () => {
    let done = false;
    const finish = (value: T | null) => {
      if (done || stopped) return;
      done = true;
      clearTimeout(timer);
      timer = setTimeout(tick, handle(value));
    };
    timer = setTimeout(() => finish(null), READ_TIMEOUT_MS);
    read().then(finish, () => finish(null));
  };
  tick();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
