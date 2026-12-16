/**
 * 「子スレの起動先」を Python から引く・切り替える(`scripts/child_provider_mode.py`、JSON 1行)。
 * 画面はファイルを書かず、この1本を RPC 越しに呼ぶだけ。設定の場所と python は確認箱と同じ:
 * - TOPOS_CONFIRM_BOX_JUDGMENT_CLI_DIR … ToposAI-Mini-Project のチェックアウトの根
 * - TOPOS_WINDOWB_PANEL_PYTHON     … 使う python(既定: macOS の CommandLineTools の python3)
 *
 * `show` は短時間キャッシュする(サイドバーが60秒毎に引くので python の起動を1回にまとめる)。
 * `set` はキャッシュせず必ず呼び、終了コードも見る(3=書いたが実際の起動先と食い違う)。
 * 表示の文言は `shared/spawn-provider.ts` が決め、画面は受け取った文字列を描くだけにする。
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  SpawnProviderCandidateOut,
  SpawnProviderNowOut,
  SpawnProviderSetOut,
  SpawnProviderShowOut,
} from "../shared/contract.js";
import {
  spawnProviderBillingCandidates,
  spawnProviderGroupLine,
  spawnProviderLine,
  spawnProviderOptionText,
  spawnProviderReviewCandidates,
  spawnProviderReviewLine,
  spawnProviderUiLine,
} from "../shared/spawn-provider.js";

const DEFAULT_PYTHON = "/Library/Developer/CommandLineTools/usr/bin/python3";
const DEFAULT_CLI_DIR = path.join(os.homedir(), "repos", "ToposAI-Mini-Project");
const CLI_TIMEOUT_MS = 30_000;
const SHOW_CACHE_MS = 20_000;

/** 使うスクリプトと python の場所(確認箱と同じ環境変数から)。 */
export function resolveSpawnProviderScript(env: NodeJS.ProcessEnv = process.env): {
  script: string;
  python: string;
} {
  const dir = env.TOPOS_CONFIRM_BOX_JUDGMENT_CLI_DIR?.trim() || DEFAULT_CLI_DIR;
  return {
    script: path.join(path.resolve(dir), "scripts", "child_provider_mode.py"),
    python: env.TOPOS_WINDOWB_PANEL_PYTHON?.trim() || DEFAULT_PYTHON,
  };
}

/** 最後の `{` で始まる行を読む(標準出力に警告が混ざっても壊れない)。 */
export function parseJsonLine<T>(stdout: string): T {
  const lines = stdout.split("\n").map((l) => l.trim());
  const last = lines.findLast((l) => l.startsWith("{"));
  if (!last) throw new Error("child_provider_mode: no JSON line in output");
  return JSON.parse(last) as T;
}

function run(args: string[], env: NodeJS.ProcessEnv): Promise<{ stdout: string; code: number }> {
  const { script, python } = resolveSpawnProviderScript(env);
  return new Promise((resolve, reject) => {
    // スクリプトの有無は呼ぶたびに見る(チェックアウトを移しても再起動まで「読めない」に固定されない)。
    if (!fs.existsSync(script)) {
      reject(new Error(`起動先のスクリプトがありません(${script})`));
      return;
    }
    execFile(
      python,
      [script, ...args],
      {
        cwd: path.dirname(script),
        // 解決に使った env を子へそのまま渡す(継承だけだと、差し替え用の CHILD_* / TOPOS_STATE_DIR 等が
        // サーバ側の解決と子が見ている環境で食い違う。PATH 等は継承側で補う)。
        env: { ...process.env, ...env },
        timeout: CLI_TIMEOUT_MS,
        maxBuffer: 4 * 1024 * 1024,
        killSignal: "SIGKILL",
      },
      (error, stdout) => {
        if (error) {
          if (error.killed || error.signal === "SIGKILL" || error.signal === "SIGTERM") {
            reject(new Error(`時間切れ(${CLI_TIMEOUT_MS / 1000}秒)`));
            return;
          }
          // set は「書いたが食い違う」でも JSON を出して終了3で終わる。読めるなら結果として返す。
          const code = typeof error.code === "number" ? error.code : 2;
          if (stdout.trim()) {
            resolve({ stdout, code });
            return;
          }
          reject(error);
          return;
        }
        resolve({ stdout, code: 0 });
      },
    );
  });
}

/** Python の `show --json` の形(必要な所だけ)。 */
interface RawShow {
  ok?: boolean;
  provider_line?: string;
  subagent_line?: string | null;
  review_line?: string | null;
  now?: SpawnProviderNowOut | null;
  ui_line?: string | null;
  candidates?: {
    name?: string;
    label?: string;
    detail?: string;
    billing?: string | null;
    current?: boolean;
  }[];
  review_candidates?: {
    name?: string;
    label?: string;
    detail?: string;
    current?: boolean;
  }[];
  running?: { line?: string; mismatch?: number };
  status?: { line?: string; alert?: boolean };
  review_billing_line?: string;
  daily_billing_line?: string;
  review_billing_current?: string | null;
  daily_billing_current?: string | null;
  error?: string;
}

function unreadable(error: string): SpawnProviderShowOut {
  return {
    ok: false,
    line: "子スレ: 読めない",
    review_line: null,
    ui_line: null,
    candidates: [],
    review_candidates: [],
    error,
  };
}

/** 出口レビュー・日時点検の Batch/サブスクの欄(読めない欄は出さない)。 */
function billingFields(raw: RawShow): Partial<SpawnProviderShowOut> {
  return {
    ...(raw.review_billing_line ? { review_billing_line: raw.review_billing_line } : {}),
    ...(raw.daily_billing_line ? { daily_billing_line: raw.daily_billing_line } : {}),
    ...(raw.review_billing_current === "batch" || raw.review_billing_current === "subscription"
      ? { review_billing_current: raw.review_billing_current }
      : {}),
    ...(raw.daily_billing_current === "batch" || raw.daily_billing_current === "subscription"
      ? { daily_billing_current: raw.daily_billing_current }
      : {}),
    ...(raw.review_billing_current !== undefined
      ? {
          review_billing_candidates: spawnProviderBillingCandidates(
            raw.review_billing_current === "batch" || raw.review_billing_current === "subscription"
              ? raw.review_billing_current
              : null,
          ),
        }
      : {}),
    ...(raw.daily_billing_current !== undefined
      ? {
          daily_billing_candidates: spawnProviderBillingCandidates(
            raw.daily_billing_current === "batch" || raw.daily_billing_current === "subscription"
              ? raw.daily_billing_current
              : null,
          ),
        }
      : {}),
  };
}

/** Python の生の JSON を、画面がそのまま描ける形へ。 */
export function decorateShow(raw: RawShow): SpawnProviderShowOut {
  const candidates: SpawnProviderCandidateOut[] = (raw.candidates ?? []).map((c) => {
    const metered = c.billing === "metered";
    const row = {
      name: c.name ?? "",
      label: c.label ?? c.name ?? "",
      detail: c.detail ?? "",
      metered,
      current: Boolean(c.current),
    };
    return Object.assign(row, { option_text: spawnProviderOptionText(row, row.current) });
  });
  return {
    ok: Boolean(raw.ok),
    line: spawnProviderGroupLine(
      spawnProviderLine(raw.provider_line ?? "", raw.now ?? null),
      raw.subagent_line ?? null,
    ),
    review_line: spawnProviderReviewLine(raw.review_line ?? null),
    review_candidates: spawnProviderReviewCandidates(raw.review_candidates),
    ui_line: spawnProviderUiLine(raw.ui_line ?? null),
    candidates,
    ...(raw.running?.line
      ? { running: { line: raw.running.line, mismatch: raw.running.mismatch ?? 0 } }
      : {}),
    ...(raw.status?.line
      ? { status: { line: raw.status.line, alert: raw.status.alert === true } }
      : {}),
    ...billingFields(raw),
    ...(raw.error ? { error: raw.error } : {}),
  };
}

export type SpawnProviderReader = () => Promise<SpawnProviderShowOut>;
export type SpawnProviderSetter = (input: {
  name: string;
  confirm_metered: boolean;
}) => Promise<SpawnProviderSetOut>;

export function resolveSpawnProviderReader(
  env: NodeJS.ProcessEnv = process.env,
): SpawnProviderReader {
  return async () => {
    try {
      const { stdout } = await run(["show", "--json"], env);
      return decorateShow(parseJsonLine<RawShow>(stdout));
    } catch (e) {
      return unreadable(e instanceof Error ? e.message : String(e));
    }
  };
}

function setMessage(
  ok: boolean,
  code: number,
  raw: { provider_line?: string; error?: string },
): string {
  if (ok) return `子スレ: ${(raw.provider_line ?? "").replace(/^子スレ: /, "")}`;
  const head = code === 3 ? "切り替えたが、実際に立つ先が食い違う" : "切り替えできず";
  return `${head}: ${raw.error || "理由不明"}`;
}

export function resolveSpawnProviderSetter(
  // キャッシュ付き読み取り(cachedSpawnProviderReader)は forget を持つ。set の直後に捨てないと、
  // 切り替え前の姿をキャッシュから返して画面が古い起動先を出し続ける(食い違い)。
  read: SpawnProviderReader & { forget?: () => void },
  env: NodeJS.ProcessEnv = process.env,
): SpawnProviderSetter {
  return async (input) => {
    const args = ["set", input.name, "--json"];
    if (input.confirm_metered) args.push("--confirm-metered");
    try {
      const { stdout, code } = await run(args, env);
      const raw = parseJsonLine<{
        ok?: boolean;
        provider_line?: string;
        error?: string;
        needs_confirm?: boolean;
      }>(stdout);
      // 終了コードも見る(3=書いたが、実際に立つ先と食い違う)。ok:true でも通さない。
      const ok = Boolean(raw.ok) && code === 0;
      // 切り替えた後は必ず読み直した姿を返す。キャッシュはここで捨てる
      // (呼び出し側の forget では遅く、返り値の show が切り替え前の姿になる)。
      read.forget?.();
      const show = await read();
      return {
        ok,
        code,
        tone: ok ? "ok" : "error",
        message: setMessage(ok, code, raw),
        ...(raw.needs_confirm ? { needs_confirm: true } : {}),
        show,
      };
    } catch (e) {
      return {
        ok: false,
        code: 2,
        tone: "error",
        message: `切り替えできず: ${e instanceof Error ? e.message : String(e)}`,
      };
    }
  };
}

export type SpawnProviderReviewSetter = (input: { name: string }) => Promise<SpawnProviderSetOut>;

/** 日時点検のモデルだけを切り替える(python `review-set`)。出口レビュー(安全網)は候補に無い。 */
export function resolveSpawnProviderReviewSetter(
  read: SpawnProviderReader & { forget?: () => void },
  env: NodeJS.ProcessEnv = process.env,
): SpawnProviderReviewSetter {
  return async (input) => {
    try {
      const { stdout, code } = await run(["review-set", input.name, "--commit", "--json"], env);
      const raw = parseJsonLine<{ ok?: boolean; error?: string }>(stdout);
      const ok = Boolean(raw.ok) && code === 0;
      read.forget?.();
      const show = await read();
      const current = show.review_candidates.find((c) => c.current);
      return {
        ok,
        code,
        tone: ok ? "ok" : "error",
        message: ok
          ? `日時点検: ${current?.label ?? input.name}`
          : `切り替えできず: ${raw.error || "理由不明"}`,
        show,
      };
    } catch (e) {
      return {
        ok: false,
        code: 2,
        tone: "error",
        message: `切り替えできず: ${e instanceof Error ? e.message : String(e)}`,
      };
    }
  };
}

export type SpawnProviderBillingSetter = (input: {
  target: "review" | "daily";
  name: "batch" | "subscription";
}) => Promise<SpawnProviderSetOut>;

/** 出口レビュー/日時点検を Batch かサブスクかへ切り替える(python `billing-set`)。 */
export function resolveSpawnProviderBillingSetter(
  read: SpawnProviderReader & { forget?: () => void },
  env: NodeJS.ProcessEnv = process.env,
): SpawnProviderBillingSetter {
  return async (input) => {
    try {
      const { stdout, code } = await run(["billing-set", input.target, input.name, "--json"], env);
      const raw = parseJsonLine<{ ok?: boolean; error?: string }>(stdout);
      const ok = Boolean(raw.ok) && code === 0;
      read.forget?.();
      const show = await read();
      const line = input.target === "review" ? show.review_billing_line : show.daily_billing_line;
      return {
        ok,
        code,
        tone: ok ? "ok" : "error",
        message: ok ? (line ?? "切り替えた") : `切り替えできず: ${raw.error || "理由不明"}`,
        show,
      };
    } catch (e) {
      return {
        ok: false,
        code: 2,
        tone: "error",
        message: `切り替えできず: ${e instanceof Error ? e.message : String(e)}`,
      };
    }
  };
}

/**
 * 読み取りだけ短時間キャッシュする(失敗はキャッシュしない)。set の直後は `forget` で捨てる。
 *
 * `forget` は**走っている読み取りも捨てる**(世代番号)。捨てないと、切り替えの直前に始まった
 * 読み取りが切り替え前の姿を新しい時刻でキャッシュし、画面が最大60秒古い先を出してしまう。
 */
export function cachedSpawnProviderReader(
  reader: SpawnProviderReader,
  now: () => number = Date.now,
): SpawnProviderReader & { forget(): void } {
  let at = 0;
  let value: SpawnProviderShowOut | null = null;
  let inflight: Promise<SpawnProviderShowOut> | null = null;
  let gen = 0;
  const read: SpawnProviderReader = () => {
    if (value && value.ok && now() - at < SHOW_CACHE_MS) return Promise.resolve(value);
    if (inflight) return inflight;
    const mine = gen;
    inflight = reader()
      .then((v) => {
        // 世代が変わっていたら(forget された)キャッシュへ書かない。
        if (mine === gen && v.ok) {
          value = v;
          at = now();
        }
        return v;
      })
      .finally(() => {
        // forget の後に始まった読み取りの inflight を、古い約束が消さないようにする。
        if (mine === gen) inflight = null;
      });
    return inflight;
  };
  return Object.assign(read, {
    forget() {
      gen += 1;
      value = null;
      at = 0;
      inflight = null;
    },
  });
}
