import fs from "node:fs";
import path from "node:path";
import os from "node:os";

/** 判断状態の置き場(card-direct.ts の judgmentStateDir と同じ規則。依存を増やさずここにも置く)。 */
export function judgmentStateDir(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.TOPOS_JUDGMENT_WINDOW_DIR?.trim();
  return override
    ? path.resolve(override.replace(/^~(?=$|\/)/, os.homedir()))
    : path.join(os.homedir(), ".local", "state", "toposai", "judgment_window");
}

/**
 * 窓口(旧窓口B)のスレIDの候補をサーバー側で引く。ID を直書きせず役の登録ファイルを読む。
 * - 候補の順は Python(`antigravity/utils/role_agent_ids.py` の window)と揃える:
 *   `windows/B.id`(window)を先に、`fable_window.id` を次に返す。
 * - Python は先頭がアーカイブ済みのときだけ次へ進む。アーカイブ判定と「一覧に居て
 *   アーカイブされていない最初の1つ」の選択はクライアント側(`pickWindowBAgentId`)が行い、
 *   サーバーは候補を順序どおりに渡すだけにする(二重実装にしない)。
 * - どちらの候補も、権限や書き込み先の決定には使わない(表示の入口だけ)。
 */
export type WindowBAgentReason = "ok" | "no_registration" | "empty_or_broken";

export interface WindowBAgentResolution {
  /** 候補ID(先頭=window、その次=fable_window)。読めたものだけを順序どおりに並べる。 */
  candidateIds: string[];
  reason: WindowBAgentReason;
  source: string;
  message: string;
}

const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function readIdFile(
  file: string,
): { kind: "missing" } | { kind: "broken" } | { kind: "id"; id: string } {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return { kind: "missing" };
  }
  const lines = text
    .split("\n")
    .map((l) => l.replace(/#.*/, "").trim())
    .filter(Boolean);
  const found = lines.find((l) => ID_RE.test(l));
  return found ? { kind: "id", id: found.toLowerCase() } : { kind: "broken" };
}

/** 登録ファイルから両候補を Python と同じ順で引く(スレの生死・アーカイブは見ない)。 */
export function resolveWindowBAgentCandidates(
  env: NodeJS.ProcessEnv = process.env,
  stateDir: string = judgmentStateDir(env),
): WindowBAgentResolution {
  const override = env.TOPOS_WINDOW_B_AGENT_ID?.trim().toLowerCase() ?? "";
  if (override && ID_RE.test(override)) {
    return { candidateIds: [override], reason: "ok", source: "env", message: "" };
  }
  const candidates: { file: string; source: string }[] = [
    { file: path.join(stateDir, "windows", "B.id"), source: "windows/B.id" },
    { file: path.join(stateDir, "fable_window.id"), source: "fable_window.id" },
  ];
  const ids: string[] = [];
  const sources: string[] = [];
  let sawBroken = false;
  for (const c of candidates) {
    const r = readIdFile(c.file);
    if (r.kind === "id") {
      if (!ids.includes(r.id)) ids.push(r.id);
      sources.push(c.source);
    }
    if (r.kind === "broken") sawBroken = true;
  }
  if (ids.length > 0) {
    return { candidateIds: ids, reason: "ok", source: sources.join(","), message: "" };
  }
  if (sawBroken) {
    return {
      candidateIds: [],
      reason: "empty_or_broken",
      source: "",
      message: "窓口の登録が空、または壊れています",
    };
  }
  return {
    candidateIds: [],
    reason: "no_registration",
    source: "",
    message: "窓口の登録がありません",
  };
}

/** 画面に出す1行(登録側の理由ごと)。候補が読める場合は空。検知用に reason を付ける。 */
export function windowBOpenErrorText(r: { reason: WindowBAgentReason; message: string }): string {
  if (r.reason === "ok") return "";
  if (r.reason === "empty_or_broken") return "指示一覧を開けませんでした(窓口の登録が壊れています)";
  return "指示一覧を開けませんでした(窓口の登録がありません)";
}
