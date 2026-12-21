/**
 * 優先順位の行の「束の経過」。中身は `scripts/bundle_progress_note.py show --project <ID> --json` の答え。
 *
 * 数え方・束の決め方は道具の側(1か所)だけで持ち、ここは呼んで読むだけ(条件を書き写さない。
 * server/presentable-count.ts と同じ流儀)。模型は呼ばない。
 *
 * 失敗(道具が無い・時間切れ・束に結びつかない)はすべて null にして、詳細のほかの欄は出す。
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DEFAULT_PYTHON = "/Library/Developer/CommandLineTools/usr/bin/python3";
const DEFAULT_REPO = path.join(os.homedir(), "repos", "ToposAI-Mini-Project");
export const BUNDLE_TIMEOUT_MS = 3_000;

/** 契約の `bundle` 欄と同じ形(ここで独立に定義し、契約の型へはそのまま渡せる)。 */
export interface BundleEntry {
  ledgerId: string;
  at: string;
  title: string;
  tests: string;
  report: string;
  lines: string[];
}
export interface BundleProgress {
  id: string;
  name: string;
  path: string;
  entries: BundleEntry[];
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** 道具の JSON を契約の形へ。entries が無い古い道具でも、ノートの path があれば表示は出す。 */
export function toBundleProgress(raw: unknown): BundleProgress | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  if (rec.error || typeof rec.bundle_id !== "string" || !rec.bundle_id) return null;
  const entries = Array.isArray(rec.items) ? rec.items : [];
  return {
    id: rec.bundle_id,
    name: str(rec.bundle_name),
    path: str(rec.path),
    entries: entries
      .filter((e): e is Record<string, unknown> => !!e && typeof e === "object")
      .map((e) => ({
        ledgerId: str(e.ledgerId),
        at: str(e.at),
        title: str(e.title),
        tests: str(e.tests),
        report: str(e.report),
        lines: Array.isArray(e.lines)
          ? e.lines.filter((x): x is string => typeof x === "string")
          : [],
      })),
  };
}

/** 束の経過を返す関数。null=取れない(束が無い・失敗・時間切れ)。 */
export type BundleRunner = (projectId: string) => Promise<BundleProgress | null>;

/**
 * 道具を呼ぶ関数を作る。道具が無ければ null(欄は空)。
 * - TOPOS_CONFIRM_BOX_BUNDLE_CLI_DIR … ToposAI-Mini-Project のチェックアウトの根
 * - TOPOS_CONFIRM_BOX_BUNDLE_PYTHON  … 使う python
 * - TOPOS_CONFIRM_BOX_BUNDLE_TIMEOUT_MS … 時間切れ(既定 3 秒)
 */
export function resolveBundleRunner(env: NodeJS.ProcessEnv = process.env): BundleRunner | null {
  const dir = env.TOPOS_CONFIRM_BOX_BUNDLE_CLI_DIR?.trim() || DEFAULT_REPO;
  const script = path.join(path.resolve(dir), "scripts", "bundle_progress_note.py");
  if (!fs.existsSync(script)) return null;
  const python = env.TOPOS_CONFIRM_BOX_BUNDLE_PYTHON?.trim() || DEFAULT_PYTHON;
  const timeoutMs = Number(env.TOPOS_CONFIRM_BOX_BUNDLE_TIMEOUT_MS) || BUNDLE_TIMEOUT_MS;
  return (projectId: string) =>
    new Promise<BundleProgress | null>((resolve) => {
      execFile(
        python,
        [script, "show", "--project", projectId, "--json"],
        {
          cwd: path.dirname(script),
          timeout: timeoutMs,
          maxBuffer: 1024 * 1024,
          killSignal: "SIGKILL",
        },
        (_error, stdout) => {
          try {
            // 1つの JSON。末尾の行を読む(警告が stdout に混ざっても壊れない)
            const text = String(stdout).trim().split("\n").pop() ?? "";
            resolve(toBundleProgress(JSON.parse(text)));
          } catch {
            resolve(null);
          }
        },
      );
    });
}

/** 詳細へ足す束の欄。getter が無い・例外・時間切れは undefined(欄を出さないだけ)。 */
export async function readBundleField(
  getter: BundleRunner | null,
  projectId: string,
  timeoutMs = BUNDLE_TIMEOUT_MS,
): Promise<BundleProgress | undefined> {
  if (!getter) return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const slow = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), timeoutMs);
    });
    return (await Promise.race([getter(projectId), slow])) ?? undefined;
  } catch {
    return undefined;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
