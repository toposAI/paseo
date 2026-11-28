/**
 * サイドバー下部の「ユーザー判断」バッジ = **窓口Aがいま出せる件数**。
 *
 * 数えるのは判断窓口の Python 側(`antigravity/utils/judgment_window.py badge-count`)1か所だけ。
 * ここは呼んで数字を読むだけで、出せる/出せないの条件は書き写さない。
 * 2026-10-28 ユーザー「そしたらバッジださないでよ。そして開くとカードあったけど？」: バッジが open の
 * 総数を数えていたため、裏方が検討中の件など窓口Aが出さない件まで数え、開いても窓口に何も出ない
 * (逆に開くとカードがあった)状態が起きた。数える側と選ぶ側が別の条件なのが毎回の原因。
 *
 * 数字の意味: 窓口は1問ずつしか出さないので **1=次の `next` が1件返す / 0=出せるものがない**。
 * 0 のときバッジは出さない。null は「数えられない」(ノート置き場が見えない等)で、
 * 0 と区別して数字を出さない。
 *
 * 設定(どちらも未設定なら既定のチェックアウトをそのまま使う):
 * - TOPOS_CONFIRM_BOX_JUDGMENT_CLI_DIR … ToposAI-Mini-Project のチェックアウトの根
 *   (既定: `~/repos/ToposAI-Mini-Project`。中に `antigravity/utils/judgment_window.py`)
 * - TOPOS_CONFIRM_BOX_JUDGMENT_PYTHON  … 使う python(既定: macOS の CommandLineTools の python3)
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { badgeSources } from "./stamp-sources.js";
import { fileStamp, stampedCache } from "./stamped-cache.js";

const DEFAULT_PYTHON = "/Library/Developer/CommandLineTools/usr/bin/python3";
const DEFAULT_CLI_DIR = path.join(os.homedir(), "repos", "ToposAI-Mini-Project");
const CLI_TIMEOUT_MS = 10_000;

/** 窓口Aがいま出せる件数(1/0)を返す関数。null=数えられない(0件と区別する)。 */
export type PresentableRunner = () => Promise<number | null>;

/**
 * バッジの2つの数字。`presentable`=窓口Aがいま出せる件数(1/0)、`total`=確認箱の open(未回答)総数。
 * どちらも null=数えられない(0件と区別する)。2026-10-30 ユーザー「確認箱に10件くらいはいっているのに、
 * サイドバー下のバッジは1」→「出せる数/総数」の両方を出す。総数も Python(`badge-count` の `total`)が数え、
 * ここでは条件を書き写さない。
 */
export interface BadgeCounts {
  presentable: number | null;
  total: number | null;
  /** うち裏方が検討中の件数(確認箱の内訳用)。古い Python では null */
  consulting: number | null;
  /**
   * 「カードが出せる」判断ノートの id 一覧(Python の `answerable` 1か所の答え。`total` はその長さ)。
   * 一覧の各行へ印として渡し、バッジと一覧の条件を揃える(2026-11-12)。古い Python では null。
   */
  answerableIds: string[] | null;
  /**
   * 確認箱チャット欄で「決定をはっきり言った」カードの逐語 {判断ノートid: 発言}。
   * カードはチャットでは閉じない(ユーザーが「完了」を押す)ので、一覧に「結論: ○○(チャットで決定)。
   * 完了を押すと閉じます」の印を出すためのデータ(2026-11-12)。古い Python では空。
   */
  chatConclusions: Record<string, string>;
}
export type BadgeRunner = () => Promise<BadgeCounts>;

const UNKNOWN_COUNTS: BadgeCounts = {
  presentable: null,
  total: null,
  consulting: null,
  answerableIds: null,
  chatConclusions: {},
};

function asConclusions(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (v && typeof v === "object" && !Array.isArray(v)) {
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (typeof x === "string" && x) out[k] = x;
    }
  }
  return out;
}

function asIds(v: unknown): string[] | null {
  return Array.isArray(v) && v.every((x) => typeof x === "string") ? (v as string[]) : null;
}

function asCount(v: unknown): number | null {
  return typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null;
}

/**
 * バッジの数字(presentable)を決める。**TS 側の集合(`open`)では 0 を確定しない**:
 * `open` は確認箱の行の集合で、窓口の候補(抱えたままの件など)と条件が違いうるため、`open` が空でも
 * 窓口は1件出せることがある(出口レビュー2巡目 指摘1)。Python を呼ばないのは「判断ノートを読まない設定」
 * のときだけ(その設定では窓口に出す件が無い)。
 * @param vaultEnabled 判断ノートを読む設定か。偽なら null(出す件が無い)
 * @param counter Python に聞く関数。無い(チェックアウトが無い)なり例外なら null(0件と偽らない)
 */
export async function computePresentable(
  vaultEnabled: boolean,
  counter: PresentableRunner | null,
): Promise<number | null> {
  if (!vaultEnabled || !counter) return null;
  try {
    return await counter();
  } catch {
    return null;
  }
}

/** `computePresentable` の2数版。判断ノートを読まない設定・Python が無い・例外はどちらも null。 */
export async function computeBadge(
  vaultEnabled: boolean,
  counter: BadgeRunner | null,
): Promise<BadgeCounts> {
  if (!vaultEnabled || !counter) return UNKNOWN_COUNTS;
  try {
    return await counter();
  } catch {
    return UNKNOWN_COUNTS;
  }
}

/** 窓口Aがいま出せる件数だけを返す関数(`resolveBadgeCounter` の presentable 側)。 */
export function resolvePresentableCounter(
  env: NodeJS.ProcessEnv = process.env,
): PresentableRunner | null {
  const run = resolveBadgeCounter(env);
  if (!run) return null;
  return async () => (await run()).presentable;
}

/** 2つの数字を返す関数。設定が解決できなければ null(=バッジは数字を出さない)。 */
export function resolveBadgeCounter(env: NodeJS.ProcessEnv = process.env): BadgeRunner | null {
  const dir = env.TOPOS_CONFIRM_BOX_JUDGMENT_CLI_DIR?.trim() || DEFAULT_CLI_DIR;
  const script = path.join(path.resolve(dir), "antigravity", "utils", "judgment_window.py");
  if (!fs.existsSync(script)) return null;
  const python = env.TOPOS_CONFIRM_BOX_JUDGMENT_PYTHON?.trim() || DEFAULT_PYTHON;
  return () =>
    new Promise<BadgeCounts>((resolve) => {
      execFile(
        python,
        [script, "badge-count"],
        {
          cwd: path.dirname(script),
          timeout: CLI_TIMEOUT_MS,
          maxBuffer: 64 * 1024,
          // 画面を開いた時は待たせすぎない(取れなければ数字を出さないだけ)
          killSignal: "SIGKILL",
        },
        (error, stdout) => {
          try {
            // 1行だけの JSON。末尾の行を読む(警告が stderr に出ても壊れない)
            const parsed = JSON.parse(stdout.trim().split("\n").pop() ?? "") as {
              presentable?: unknown;
              total?: unknown;
              consulting?: unknown;
              answerable_ids?: unknown;
              chat_conclusions?: unknown;
            };
            // 片方だけ壊れていても、もう片方は生かす(総数が無い古い Python でも presentable は出す)
            resolve({
              presentable: asCount(parsed.presentable),
              total: asCount(parsed.total),
              consulting: asCount(parsed.consulting),
              answerableIds: asIds(parsed.answerable_ids),
              chatConclusions: asConclusions(parsed.chat_conclusions),
            });
          } catch {
            resolve(UNKNOWN_COUNTS);
          }
        },
      );
    });
}

/** 読む元が変わらなくても取り直す間隔(印の期限・カードの寿命など時刻だけで変わる分)。 */
const MAX_AGE_MS = 120_000;
/** 数えられなかった(打ち切り等)ときに取り直すまでの間隔。 */
const RETRY_UNKNOWN_MS = 10_000;

/**
 * 同じ数字を、読む元のファイルが変わらない限り使い回す(python を起動しない)。
 * 変わったら前回の値をすぐ返して裏で取り直す。初回と書き込み直後(`invalidate`)だけ待つ。
 * 数えられなかった値(`isKnown` が偽)は前回の数を上書きせず、前回が無いときだけ短時間返す。
 */
export function cachedPresentableCounter<T = number | null>(
  runner: (() => Promise<T>) | null,
  options: { stamp?: () => Promise<string>; maxAgeMs?: number; now?: () => number } = {},
): ((() => Promise<T>) & { invalidate(): void }) | null {
  if (!runner) return null;
  const cache = stampedCache<T>({
    stamp: options.stamp ?? (() => fileStamp(badgeSources())),
    run: () => runner(),
    maxAgeMs: options.maxAgeMs ?? MAX_AGE_MS,
    serveStale: true,
    cacheable: isKnown,
    retryMs: RETRY_UNKNOWN_MS,
    now: options.now,
  });
  return Object.assign(() => cache.get(), { invalidate: () => cache.invalidate() });
}

function isKnown(value: unknown): boolean {
  if (value && typeof value === "object") {
    const v = value as Partial<BadgeCounts>;
    return !(v.presentable === null && v.total === null && v.answerableIds === null);
  }
  return value !== null;
}
