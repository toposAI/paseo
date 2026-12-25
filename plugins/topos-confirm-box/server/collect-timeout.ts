/**
 * 仕事の Promise を、時間内に返らなければ null にする。
 *
 * 時間切れの後も仕事は裏で続く(止めない)。タイマーは仕事が先に終わったときも
 * 時間切れのときも必ず片付ける(残ったタイマーがプロセスを待たせないため)。
 * 仕事が例外で終わったら、その例外をそのまま返す(時間切れとは区別する)。
 */
export function withTimeout<T>(work: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

/** 時間切れのときの一覧の出し方(前回の一覧・空の一覧)。`stale` は前回の一覧を使ったことの印。 */
export interface TimedOutput<T> {
  out: T;
  /** 前回の一覧が使えた(時間切れで中身が古いかもしれない)。 */
  known: boolean;
  /** 時間切れで前回の一覧を使った。 */
  stale: boolean;
}

/**
 * 時間切れの後の出し方を決める純関数。
 * - 前回の一覧があれば、それを `known: true, stale: true` で返す。
 * - 前回の一覧が無ければ、`empty()` の空の一覧を `known: false` で返す。
 */
export function afterTimeout<T>(lastGood: T | null, empty: () => T): TimedOutput<T> {
  if (lastGood) return { out: lastGood, known: true, stale: true };
  return { out: empty(), known: false, stale: false };
}

/**
 * 止まった指紋の読み取りを、終わるまで覚えて使い回す。
 * - 時間内に終わった回は、その都度 `start` を呼んで新しく読む(古い指紋は使わない)。
 * - 時間切れになった読み取りがまだ終わっていない間は、新しく `start` を呼ばず同じものを待つ
 *   (固まった読み取りが毎回増えないため)。終わったら覚えを消す。
 * - `reset()` のあとは覚えを捨てる。それより前に始まった読み取りの結果は、以後の回に使わない
 *   (世代が違うので `start` を新しく呼ぶ)。
 */
export function gateStampWork(
  start: () => Promise<string>,
  ms: number,
  timeoutValue: string,
): { run(): Promise<string>; reset(): void } {
  let epoch = 0;
  let hung: { epoch: number; promise: Promise<string> } | null = null;
  return {
    run(): Promise<string> {
      let work: Promise<string>;
      if (hung && hung.epoch === epoch) {
        work = hung.promise;
      } else {
        hung = null;
        work = start();
      }
      const mine = epoch;
      const forget = (): void => {
        if (hung?.promise === work) hung = null;
      };
      work.then(forget, forget);
      return withTimeout(work, ms).then((v) => {
        if (v !== null) return v;
        if (mine === epoch && (!hung || hung.epoch !== epoch)) {
          hung = { epoch: mine, promise: work };
        }
        return timeoutValue;
      });
    },
    reset(): void {
      epoch += 1;
      hung = null;
    },
  };
}
