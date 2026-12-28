/**
 * 承認待ち(permit)の振り分け = **確認箱に出さず総司令塔の受け箱へ回す**(2026-11-21)。
 *
 * ユーザー原文「確認箱に定期的にBashとかの許可がでるんだけど、ださないで総司令塔で判断して許可してよ」。
 * 判定と受け箱への投函は Python 側1か所(`scripts/permit_box_router.py`)が持つ。ここは
 * 材料を渡して「箱から隠す要求ID」を受け取り、一覧から外すだけ。**規則を書き写さない**。
 *
 * 失敗したら**何も隠さない**(fail-open)。判定できないことを理由に承認待ちを箱から消すと、
 * 誰も押さないまま子スレが止まる。
 *
 * 設定(どちらも未設定なら既定のチェックアウト):
 * - TOPOS_CONFIRM_BOX_PERMIT_CLI_DIR … ToposAI-Mini-Project のチェックアウトの根
 * - TOPOS_CONFIRM_BOX_PERMIT_PYTHON  … 使う python(既定: macOS の CommandLineTools の python3)
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DEFAULT_PYTHON = "/Library/Developer/CommandLineTools/usr/bin/python3";
const DEFAULT_CLI_DIR = path.join(os.homedir(), "repos", "ToposAI-Mini-Project");
const CLI_TIMEOUT_MS = 10_000;
// `scripts/permit_box_router.py` の `PROTOCOL_VERSION` と揃える。合わない出力は全件箱に出す
const PROTOCOL_VERSION = 1;
/** 同じ承認待ちの集合を何度も判定しない(画面の更新ごとに python を起こさない)。 */
const CACHE_MS = 5_000;

/** `permitsToItems` に渡す前の材料。エージェント1件と、その承認待ちの配列。 */
export interface PermitAgentInput {
  id: string;
  title: string;
  cwd: string;
  pending: Array<Record<string, unknown>>;
}

/** 隠す要求IDの集合(`"<agentId>:<requestId>"`)。判定できなければ空(全部箱に残す)。 */
export interface PermitHideResult {
  hide: Set<string>;
  detail: string;
  ok: boolean;
}

const NOTHING: PermitHideResult = { hide: new Set(), detail: "", ok: false };

/** `permitsToItems` の項目から、隠す判定に使う ID を作る。 */
export function permitKey(agentId: string, requestId: string): string {
  return `${agentId}:${requestId}`;
}

/**
 * 確認箱の項目から「総司令塔が決める」ものだけを外す。
 * 項目IDは `permit:<agentId>:<requestId>`(`permits.ts` `permitsToItems`)。この形でない項目・
 * 隠す集合に無い項目はそのまま残す(判定できないものを消さない)。
 */
export function filterCoordinatorPermits<T extends { id: string }>(
  items: T[],
  hidden: Set<string> | null,
): T[] {
  if (!hidden || hidden.size === 0) return items;
  return items.filter((it) => {
    const m = /^permit:([^:]+):(.+)$/.exec(it.id);
    if (!m) return true;
    return !hidden.has(permitKey(m[1], m[2]));
  });
}

/**
 * 隠す要求IDを受け取る関数。null = 振り分けを使わない(設定が無い/スクリプトが無い)。
 */
export type PermitRouteRunner = (agents: PermitAgentInput[]) => Promise<PermitHideResult>;

/**
 * 振り分けの子どもを起こす環境。呼び手は `process.env` を触らず `env` 引数で渡す
 * (並行する別の試験に環境の書き換えを漏らさない)。`PYTHONDONTWRITEBYTECODE` で
 * 作業ツリーに `__pycache__` を残さない。版の確認用に `--version` だけを起こす口もここ。
 */
export function permitRouterChildEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return { ...env, PYTHONDONTWRITEBYTECODE: "1" };
}

/** 振り分けの台本が名乗る版(`--version` の1行)。読めなければ null。非同期(イベントループを止めない)。 */
export function permitRouterScriptVersion(
  python: string,
  script: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<number | null> {
  return new Promise((resolve) => {
    execFile(
      python,
      [script, "--version"],
      { env: permitRouterChildEnv(env), timeout: CLI_TIMEOUT_MS, encoding: "utf8" },
      (error, stdout) => {
        if (error) {
          resolve(null);
          return;
        }
        const v = Number.parseInt(stdout.trim(), 10);
        resolve(Number.isFinite(v) ? v : null);
      },
    );
  });
}

/** 同期版は持たない(初回確認だけでイベントループを数十〜数百ms止めると一覧全体の応答が詰まる)。 */

export function resolvePermitRouter(
  env: NodeJS.ProcessEnv = process.env,
): PermitRouteRunner | null {
  const dir = env.TOPOS_CONFIRM_BOX_PERMIT_CLI_DIR?.trim() || DEFAULT_CLI_DIR;
  const script = path.join(path.resolve(dir), "scripts", "permit_box_router.py");
  if (!fs.existsSync(script)) return null;
  const python = env.TOPOS_CONFIRM_BOX_PERMIT_PYTHON?.trim() || DEFAULT_PYTHON;
  // 版の食い違いは溜め込まずに1回だけ見る(合わなければ `hide` を空で返し全件箱に出す)
  let check = 0; // 0=未確認 / 1=合う / -1=合わない
  let checking: Promise<void> | null = null;
  const ensureChecked = (): Promise<boolean> => {
    if (check !== 0) return Promise.resolve(check > 0);
    checking ??= permitRouterScriptVersion(python, script, env).then((v) => {
      check = v === PROTOCOL_VERSION ? 1 : -1;
    });
    return checking.then(() => check > 0);
  };
  const runRouter = (agents: PermitAgentInput[], resolve: (v: PermitHideResult) => void): void => {
      let payload: string;
      try {
        payload = JSON.stringify({ agents });
      } catch {
        resolve(NOTHING);
        return;
      }
      const child = execFile(
        python,
        [script],
        {
          cwd: path.dirname(path.dirname(script)),
          env: permitRouterChildEnv(env),
          timeout: CLI_TIMEOUT_MS,
          maxBuffer: 256 * 1024,
          killSignal: "SIGKILL",
        },
        (error, stdout) => {
          try {
            const lines = stdout.trim().split("\n");
            const parsed = JSON.parse(lines[lines.length - 1] ?? "") as {
              v?: unknown;
              hide?: unknown;
              detail?: unknown;
            };
            // 取り決めの版を確かめる。合わない版・版の無い出力は何も隠さない(全件箱に出す)
            if (parsed.v !== PROTOCOL_VERSION) {
              resolve(NOTHING);
              return;
            }
            const hide = new Set<string>();
            if (Array.isArray(parsed.hide)) {
              for (const v of parsed.hide) if (typeof v === "string" && v) hide.add(v);
            }
            if (error && hide.size === 0) {
              resolve(NOTHING);
              return;
            }
            resolve({
              hide,
              detail: typeof parsed.detail === "string" ? parsed.detail : "",
              ok: true,
            });
          } catch {
            resolve(NOTHING);
          }
        },
      );
      try {
        child.stdin?.end(payload);
      } catch {
        resolve(NOTHING);
      }
  };
  return (agents) =>
    new Promise<PermitHideResult>((resolve) => {
      if (check < 0) {
        resolve(NOTHING);
        return;
      }
      void ensureChecked().then(
        (okVersion) => {
          if (!okVersion) {
            resolve(NOTHING);
            return;
          }
          runRouter(agents, resolve);
        },
        () => resolve(NOTHING),
      );
    });
}

/**
 * 同じ材料の判定を短時間だけ使い回す。材料(エージェントと要求ID)が変われば引き直す。
 * 失敗は握りつぶさず `ok:false` のまま返す(呼び手は隠さない)。
 */
export function cachedPermitRouter(
  runner: PermitRouteRunner | null,
  cacheMs: number = CACHE_MS,
  now: () => number = Date.now,
): PermitRouteRunner | null {
  if (!runner) return null;
  let at = 0;
  let key = "";
  let value: PermitHideResult = NOTHING;
  let inflight: Promise<PermitHideResult> | null = null;
  let inflightKey = "";
  return async (agents) => {
    const k = agents
      .map((a) => `${a.id}:${a.pending.map((p) => String(p.id ?? "")).join(",")}`)
      .join("|");
    if (key && k === key && now() - at < cacheMs) return value;
    if (inflight && inflightKey === k) return inflight;
    inflightKey = k;
    inflight = runner(agents)
      .then((v) => {
        key = k;
        at = now();
        value = v;
        return v;
      })
      .finally(() => {
        inflight = null;
      });
    return inflight;
  };
}
