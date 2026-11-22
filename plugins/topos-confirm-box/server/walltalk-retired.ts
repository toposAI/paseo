/**
 * 引退の印 `W<N>.retired` をファイルから読み、判定の規則へ渡す(2026-11-22 束ねJ-1)。
 *
 * 置き場の正本は Python の `antigravity/utils/walltalk_retirement.py` と同じ
 * `~/.local/state/toposai/judgment_window/windows/`(`TOPOS_JUDGMENT_WINDOW_DIR` で差し替え可)。
 * アーカイブ済みの記録も Python の `is_archived` と同じく `~/.paseo/agents/<ws>/<id>.json` を直読みする
 * (`PASEO_HOME` で差し替え可)。
 * 規則そのものは `../shared/retired-walltalk.ts` の `isRetiredFromFacts` 1本(画面と共有)。
 *
 * 2026-11-22 出口レビュー3巡目 指摘2: 読み取りを client から server へ移した。client bundle は
 * esbuild の `platform: "neutral"` で組まれ `node:*` を解決できないため、client に `node:fs` を
 * 置くと確認箱の client 全体がビルドできなくなる(実測)。サーバ側は Node なので読める。
 * **Paseo へ状態を引かない**(`fetch_agent_request`=`refresh` は必ず `unarchiveAgentState` を通る)。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isRetiredFromFacts, sameAgent } from "../shared/retired-walltalk.js";

const HEX_ID = /^[0-9a-f][0-9a-f-]{5,35}$/;

const tilde = (v: string): string => path.resolve(v.replace(/^~(?=$|\/)/, os.homedir()));

/** 壁打ちの登録・印の置き場。読めなければ null(呼び出し側は「分からない」に倒す)。 */
export function judgmentWindowDir(env: NodeJS.ProcessEnv = process.env): string | null {
  try {
    const override = env.TOPOS_JUDGMENT_WINDOW_DIR?.trim();
    if (override) return tilde(override);
    return path.join(os.homedir(), ".local", "state", "toposai", "judgment_window");
  } catch {
    return null;
  }
}

/** Paseo の記録の置き場(`~/.paseo`)。 */
export function paseoHome(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.PASEO_HOME?.trim();
  return override ? tilde(override) : path.join(os.homedir(), ".paseo");
}

/** 記録の `archivedAt`。true=アーカイブ済み / false=生きている / null=分からない(記録が無い・読めない)。 */
export function isArchived(agentId: string, home: string): boolean | null {
  const dir = path.join(home, "agents");
  let workspaces: string[];
  try {
    workspaces = fs.readdirSync(dir);
  } catch {
    return null;
  }
  for (const ws of workspaces) {
    const file = path.join(dir, ws, `${agentId.trim().toLowerCase()}.json`);
    let raw: string;
    try {
      raw = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    try {
      const d = JSON.parse(raw) as { archivedAt?: unknown };
      return Boolean(d.archivedAt);
    } catch {
      continue;
    }
  }
  return null;
}

function readWindows(root: string): string[] {
  try {
    return fs.readdirSync(path.join(root, "windows"));
  } catch {
    return [];
  }
}

function firstLine(file: string): string | null {
  try {
    const v = (fs.readFileSync(file, "utf8").split("\n")[0] ?? "").trim().toLowerCase();
    return v || null;
  } catch {
    return null;
  }
}

function markerAgent(file: string): string | null {
  try {
    for (const line of fs.readFileSync(file, "utf8").split("\n")) {
      if (line.startsWith("agent:")) {
        const v = line.slice("agent:".length).trim().toLowerCase();
        return v || null;
      }
    }
  } catch {
    /* 読めない=相手不明 */
  }
  return null;
}

/**
 * agent ID から壁打ちのキー(`W<N>`)を引く。登録(`W<N>.id`)に一致しなければ、
 * 印の `agent:` 行とも照合する(登録が書き換わった後でも元の ID を引退扱いにする)。
 */
export function walltalkKeyOf(
  agentId: string,
  root: string | null = judgmentWindowDir(),
): string | null {
  if (!root) return null;
  const names = readWindows(root);
  const windows = path.join(root, "windows");
  for (const name of names) {
    const m = /^(W\d{1,2})\.id$/.exec(name);
    if (!m) continue;
    const recorded = firstLine(path.join(windows, name));
    if (!recorded || !HEX_ID.test(recorded)) continue;
    if (sameAgent(recorded, agentId)) return m[1];
  }
  for (const name of names) {
    const m = /^(W\d{1,2})\.retired$/.exec(name);
    if (!m) continue;
    const marked = markerAgent(path.join(windows, name));
    if (marked && HEX_ID.test(marked) && sameAgent(marked, agentId)) return m[1];
  }
  return null;
}

/**
 * その agent ID が引退した壁打ちか。読めない・壁打ちでないときは false(止めすぎない)。
 *
 * 2026-11-22 出口レビュー3巡目 指摘1: 免除はスレ単位。印に書いた本人は、引き継ぎで後継が登録されて
 * 生きていても引退扱いのまま(`isRetiredFromFacts` が規則の正本)。
 */
export function isRetiredWalltalk(
  agentId: string,
  opts: { root?: string | null; home?: string } = {},
): boolean {
  const root = opts.root === undefined ? judgmentWindowDir() : opts.root;
  const key = walltalkKeyOf(agentId, root);
  if (!root || !key) return false;
  const windows = path.join(root, "windows");
  const markerFile = path.join(windows, `${key}.retired`);
  // 生きているかは問い合わせたスレ自身の記録で見る(Python の `is_archived(agent_id)` と同じ。
  // 登録 key が違っても、印の agent: 行で引いた本人の記録を読む)
  return isRetiredFromFacts(agentId, key, {
    marker: fs.existsSync(markerFile),
    markerAgent: markerAgent(markerFile),
    registeredId: firstLine(path.join(windows, `${key}.id`)),
    archived: isArchived(agentId, opts.home ?? paseoHome()),
  });
}
