/**
 * 窓口Bの指示の一覧を Python から引く(`antigravity/utils/window_b_instruction_panel.py` の CLI、JSON 1行)。
 * 確認箱のバッジ(`presentable-count.ts`)と同じ形: チェックアウトの場所と python を設定で変えられ、
 * 読む元が変わらない限り控えを返し、取れなければ例外(空の一覧として出さない)。
 *
 * 設定(どちらも未設定なら既定):
 * - TOPOS_CONFIRM_BOX_JUDGMENT_CLI_DIR … ToposAI-Mini-Project のチェックアウトの根(確認箱と同じ設定を使う)
 * - TOPOS_WINDOWB_PANEL_PYTHON     … 使う python(既定: macOS の CommandLineTools の python3)
 *
 * スクリプトの有無は**呼ばれるたびに**見る。確認箱と同じくデーモンは長く動き続けるので、起動時に1回だけ
 * 決めると、後からスクリプトが入っても(チェックアウトを別ブランチにしてマージしても)再起動まで
 * 「読めない」に固定されてしまう。
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { WindowBInstructionsOutput } from "../shared/contract.js";
import { instructionSources } from "./stamp-sources.js";
import { type CacheEntry, fileStamp, stampedCache } from "./stamped-cache.js";

const DEFAULT_PYTHON = "/Library/Developer/CommandLineTools/usr/bin/python3";
const DEFAULT_CLI_DIR = path.join(os.homedir(), "repos", "ToposAI-Mini-Project");
/**
 * 打ち切るまでの時間。中で `paseo ls --json` を呼ぶので、負荷が高いと数秒かかる。
 * 10秒だと SIGKILL されて「一覧が読めない」になっていたため30秒にした(画面は8秒キャッシュなので
 * 遅いときは前回の内容が出たまま待つ)。
 */
const CLI_TIMEOUT_MS = 30_000;
/** 読む元が変わらなくても取り直す間隔(経過時間の欄・子スレの生き死にのため)。 */
const MAX_AGE_MS = 120_000;

export type WindowBRunner = (limit: number) => Promise<WindowBInstructionsOutput>;

/** 使うスクリプトと python の場所(環境変数から)。 */
export function resolveWindowBScript(env: NodeJS.ProcessEnv = process.env): {
  script: string;
  python: string;
} {
  const dir = env.TOPOS_CONFIRM_BOX_JUDGMENT_CLI_DIR?.trim() || DEFAULT_CLI_DIR;
  return {
    script: path.join(path.resolve(dir), "antigravity", "utils", "window_b_instruction_panel.py"),
    python: env.TOPOS_WINDOWB_PANEL_PYTHON?.trim() || DEFAULT_PYTHON,
  };
}

/**
 * 一覧を引く関数を作る。**作る時点ではスクリプトの有無を見ない**(無ければ呼んだときに例外)。
 * 例外の文には探したスクリプトのパスを入れる(「チェックアウトが無い」ではなく、何が無いのかを言う)。
 */
export function resolveWindowBRunner(env: NodeJS.ProcessEnv = process.env): WindowBRunner {
  const { script, python } = resolveWindowBScript(env);
  return (limit) =>
    new Promise((resolve, reject) => {
      if (!fs.existsSync(script)) {
        reject(new Error(`指示の一覧のスクリプトがありません(${script})`));
        return;
      }
      execFile(
        python,
        [script, "--limit", String(limit)],
        {
          cwd: path.dirname(script),
          timeout: CLI_TIMEOUT_MS,
          maxBuffer: 4 * 1024 * 1024,
          killSignal: "SIGKILL",
        },
        (error, stdout) => {
          if (error) {
            // 打ち切り(時間切れ)は execFile が killSignal(SIGKILL)で落としたときだけ。
            // 素の `Command failed: ...` のままだと画面が「いま読めません(Command failed: ...)」に
            // なって何が起きたか分からないので、時間切れだと分かる文に差し替える。
            if (error.killed || error.signal === "SIGKILL" || error.signal === "SIGTERM") {
              reject(new Error(`時間切れ(${CLI_TIMEOUT_MS / 1000}秒)`));
              return;
            }
            reject(error);
            return;
          }
          try {
            // 1行だけの JSON。標準出力に警告などが混ざっても壊れないよう、JSON として読める
            // 行のうち最後のものを読む。
            const lines = stdout.split("\n").map((l) => l.trim());
            const last = lines.findLast((l) => l.startsWith("{"));
            if (!last) throw new Error("window B instructions: no JSON line in output");
            resolve(JSON.parse(last) as WindowBInstructionsOutput);
          } catch (e) {
            reject(e instanceof Error ? e : new Error(String(e)));
          }
        },
      );
    });
}

/**
 * 同じ上限の結果を短時間キャッシュする(画面は30秒毎に引くので python の起動を1回にまとめる)。
 * **失敗はキャッシュしない**(スクリプトが後から入ったら次の呼び出しで読み直す)。
 */
export function cachedWindowBRunner(
  runner: WindowBRunner,
  options: {
    /** 読む元の指紋。 */
    stamp?: () => Promise<string>;
    /** 結果の控えを置くフォルダ(Paseo 本体の再起動後も前回の内容を先に出す)。無ければ置かない。 */
    cacheDir?: string | null;
    maxAgeMs?: number;
    now?: () => number;
  } = {},
): WindowBRunner & { invalidate(): void } {
  const stamp = options.stamp ?? (() => fileStamp(instructionSources()));
  const dir = options.cacheDir ?? null;
  const file = (key: string) => path.join(dir ?? "", `windowb_instructions_${key}.json`);
  const cache = stampedCache<WindowBInstructionsOutput>({
    stamp,
    run: (key) => runner(Number(key)),
    maxAgeMs: options.maxAgeMs ?? MAX_AGE_MS,
    serveStale: true,
    now: options.now,
    load: dir
      ? (key) => {
          try {
            const saved = JSON.parse(
              fs.readFileSync(file(key), "utf8"),
            ) as CacheEntry<WindowBInstructionsOutput>;
            return Array.isArray(saved?.value?.items) && typeof saved.at === "number"
              ? saved
              : null;
          } catch {
            return null;
          }
        }
      : undefined,
    save: dir
      ? (key, entry) => {
          const tmp = `${file(key)}.tmp${process.pid}`;
          fs.promises
            .mkdir(dir, { recursive: true })
            .then(() => fs.promises.writeFile(tmp, JSON.stringify(entry)))
            .then(() => fs.promises.rename(tmp, file(key)))
            .catch(() => {}); // 置けなくても一覧は返す
        }
      : undefined,
  });
  return Object.assign((limit: number) => cache.get(String(limit)), {
    invalidate: () => cache.invalidate(),
  });
}
