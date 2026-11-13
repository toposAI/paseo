/**
 * 窓口Bの会話の上の細い帯の文言(純粋な関数だけ)。
 * 2026-10-30 ユーザー指示「窓口Bの会話の上に細い帯『指示 N件・赤1』を出し、タップで指示一覧を開く」。
 *
 * 件数は**未完了の仕事だけ**。2026-11-10 ユーザー原文「指示371件ってなってるけど、完了してるものは
 * 除外してよ、、、」。数え方は一覧の仕事の行と同じ `jobTotal` / `jobsDone` を引き算するだけで、
 * ここで数え直さない。job の欄が無い古い JSON は `total` にそのまま落とす。
 */
import type { WindowBInstructionsOutput } from "./contract.js";

/** 帯に出す件数(未完了の仕事)。済み(`jobsDone`)は引く。 */
export function openJobCount(
  data: Pick<WindowBInstructionsOutput, "total" | "jobTotal" | "jobsDone"> | null,
): number {
  if (!data) return 0;
  if (typeof data.jobTotal === "number" && typeof data.jobsDone === "number") {
    return Math.max(0, data.jobTotal - data.jobsDone);
  }
  return data.total;
}

/** 取得できていない(未取得・失敗で一度も取れていない)ときは null=帯を出さない。 */
export function bandText(
  data: Pick<WindowBInstructionsOutput, "total" | "alerts" | "jobTotal" | "jobsDone"> | null,
): string | null {
  if (!data) return null;
  const head = `指示 ${openJobCount(data)}件`;
  return data.alerts > 0 ? `${head}・赤${data.alerts}` : head;
}
