/**
 * 件数(`badge-count`)・指示の一覧の Python が読む元ファイル。ここが変わらなければ起動しない。
 * Python 側の読み先を足したら、ここにも足す(足し忘れても `maxAgeMs` で追いつく)。
 * Python 自身が書く控え(open_notes_index.json・*.lock・instruction_*_cache.json)は入れない。
 */
import os from "node:os";
import path from "node:path";
import type { StampSource } from "./stamped-cache.js";
import { resolveConfirmBoxDir } from "./box.js";
import { resolveDecisionDir } from "./vault-decisions.js";

function dirs(env: NodeJS.ProcessEnv) {
  const state =
    env.TOPOS_STATE_DIR?.trim() || path.join(os.homedir(), ".local", "state", "toposai");
  const repo =
    env.TOPOS_CONFIRM_BOX_JUDGMENT_CLI_DIR?.trim() ||
    path.join(os.homedir(), "repos", "ToposAI-Mini-Project");
  return {
    repo: path.resolve(repo),
    box: resolveConfirmBoxDir(env),
    judgment: env.TOPOS_JUDGMENT_WINDOW_DIR?.trim() || path.join(state, "judgment_window"),
    reply: env.WINDOW_B_REPLY_STATE_DIR?.trim() || path.join(state, "window_b_reply"),
    auto: path.join(state, "thread_answer_auto"),
    reviews: env.TOPOS_REVIEWS_DIR?.trim() || path.join(state, "reviews"),
  };
}

function decisionDir(env: NodeJS.ProcessEnv): string | null {
  try {
    return resolveDecisionDir(env);
  } catch {
    return null;
  }
}

const events = (n: string) => n.startsWith("events-") && n.endsWith(".jsonl");

export function badgeSources(env: NodeJS.ProcessEnv = process.env): StampSource[] {
  const d = dirs(env);
  const notes = decisionDir(env);
  const files = (base: string, names: string[]) => names.map((n) => ({ path: path.join(base, n) }));
  return [
    ...(notes
      ? [
          {
            path: notes,
            match: (n: string) => n.endsWith(".md") && /^(j-|_発言ログ_)/.test(n.normalize("NFC")),
          },
        ]
      : []),
    { path: d.box, match: events },
    { path: path.join(d.box, "archive"), match: events },
    ...files(d.box, ["pending_user_decisions.jsonl"]),
    ...files(d.judgment, [
      "claims.json",
      "priority.json",
      "mode.json",
      "PAUSED.json",
      "unrecorded_answers.jsonl",
    ]),
    { path: path.join(d.judgment, "cards"), match: (n) => !n.endsWith(".lock") },
    ...files(d.auto, ["enabled", "reported.txt", "not_clear.jsonl"]),
    {
      path: path.join(d.repo, ".claude-memory"),
      match: (n) => n.startsWith("coordinator_decisions") && n.endsWith(".md"),
    },
    { path: path.join(d.repo, "antigravity", "utils"), match: (n) => n.endsWith(".py") },
  ];
}

/** 確認箱の一覧(`collect`)が読むファイル。 */
export function collectSources(
  vaultEnabled: boolean,
  env: NodeJS.ProcessEnv = process.env,
): StampSource[] {
  const d = dirs(env);
  const notes = vaultEnabled ? decisionDir(env) : null;
  const coord =
    env.COORDINATOR_WAKEUP_STATE_DIR ||
    path.join(os.homedir(), ".local", "state", "toposai", "coordinator_wakeup_daemon");
  return [
    { path: d.box, match: (n) => events(n) || n === "pending_user_decisions.jsonl" },
    { path: path.join(d.box, "child_threads.json") },
    ...(notes ? [{ path: notes, match: (n: string) => n.endsWith(".md") }] : []),
    { path: path.join(d.judgment, "claims.json") },
    { path: path.join(coord, "domains"), match: () => true },
    { path: path.join(path.dirname(coord), "backoffice", "coordinator_id") },
  ];
}

export function instructionSources(env: NodeJS.ProcessEnv = process.env): StampSource[] {
  const d = dirs(env);
  const notes = decisionDir(env);
  const files = (base: string, names: string[]) => names.map((n) => ({ path: path.join(base, n) }));
  return [
    ...files(d.reply, [
      "window_b_items.json",
      "requests.json",
      "window_b_instruction_scope.json",
      "window_b_instruction_overrides.json",
    ]),
    {
      path:
        env.WINDOW_B_REQUEST_INBOX?.trim() ||
        path.join(d.repo, ".claude-memory", "coordinator_inbox.md"),
    },
    ...files(d.box, ["child_threads.json", "user_issue_ledger.jsonl"]),
    ...files(d.judgment, [
      "claims.json",
      "chore_hub_requests.jsonl",
      "delay_notes.json",
      "topos_coordinator.id",
    ]),
    { path: path.join(d.judgment, "windows"), match: () => true },
    ...(notes ? [{ path: notes, match: (n: string) => /^j-.*\.md$/.test(n) }] : []),
    // 報告は書き切り。増減はフォルダの更新時刻で分かる(追記は maxAge で追いつく)
    { path: d.reviews },
    { path: path.join(d.repo, ".claude", "role_unification.json") },
    { path: path.join(d.repo, "antigravity", "utils"), match: (n) => n.endsWith(".py") },
  ];
}
