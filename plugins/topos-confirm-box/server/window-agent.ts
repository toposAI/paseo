import fs from "node:fs";
import path from "node:path";
import { judgmentStateDir } from "./card-direct.js";

/**
 * 窓口Aのスレ id。`windows/A.id`(判断窓口が使っている正本)を読み、検証では環境変数で差し替える。
 * 引退の印 `windows/A.retired` があるとき、どちらも無いときは空(=自動出題しない)。
 */
export function resolveWindowAgent(
  env: NodeJS.ProcessEnv = process.env,
  stateDir: string = judgmentStateDir(env),
): string {
  const override = env.TOPOS_CARD_DIRECT_AGENT_A?.trim();
  if (override) return override;
  try {
    if (fs.existsSync(path.join(stateDir, "windows", "A.retired"))) return "";
    const lines = fs
      .readFileSync(path.join(stateDir, "windows", "A.id"), "utf8")
      .split("\n")
      .map((l) => l.replace(/#.*/, "").trim());
    return lines.find((l) => /^[0-9a-f][0-9a-f-]{7,}$/i.test(l)) ?? "";
  } catch {
    return "";
  }
}

/** デーモン再起動の直後は読み込み前で1〜2回落ちるので、続けてこの回数で「いない」とみなす。 */
export const UNKNOWN_AGENT_LIMIT = 3;

interface Miss {
  agentId: string;
  idStamp: number;
  count: number;
}

const misses = new Map<string, Miss>();

/** A.id の更新時刻(同じ id の書き直しも「書き換わった」と数える)。 */
function idStamp(stateDir: string): number {
  try {
    return fs.statSync(path.join(stateDir, "windows", "A.id")).mtimeMs;
  } catch {
    return 0;
  }
}

function currentMiss(stateDir: string, agentId: string): Miss | undefined {
  const miss = misses.get(stateDir);
  if (!miss || miss.agentId !== agentId || miss.idStamp !== idStamp(stateDir)) return undefined;
  return miss;
}

export function isWindowAgentGone(stateDir: string, agentId: string): boolean {
  return (currentMiss(stateDir, agentId)?.count ?? 0) >= UNKNOWN_AGENT_LIMIT;
}

export function noteWindowAgentError(stateDir: string, agentId: string, error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  if (!message.includes("Unknown agent")) return;
  const count = (currentMiss(stateDir, agentId)?.count ?? 0) + 1;
  misses.set(stateDir, { agentId, idStamp: idStamp(stateDir), count });
}

export function noteWindowAgentOk(stateDir: string): void {
  misses.delete(stateDir);
}
