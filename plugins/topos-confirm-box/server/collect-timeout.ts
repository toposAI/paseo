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
