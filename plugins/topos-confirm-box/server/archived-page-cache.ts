/**
 * 「畳み済みを含む一覧(1ページ)」の控え。
 *
 * この一覧はデーモンが保存済みの全スレ(1万件超)を毎回組み直すので、画面の30秒ごとの取得で
 * そのまま引くと本体の主スレッドが埋まる(2026-12-26)。次のときだけ引き直す:
 * - 前回「生きていた」スレが一覧から消えた(=畳まれた可能性。印を遅らせない)
 * - 前回見ていない行が増えた
 * - 控えが古い(`maxAgeMs`)
 * 返す中身からは今生きているスレを除く(古い状態で実時間の値を上書きしないため)。
 */
import type { ListedAgentLike } from "./unregistered-threads.js";

export const ARCHIVED_PAGE_MAX_AGE_MS = 5 * 60_000;

interface Snapshot {
  agents: ListedAgentLike[];
  liveIds: Set<string>;
  rowIds: Set<string>;
  fetchedAt: number;
}

export function createArchivedPageCache(
  maxAgeMs = ARCHIVED_PAGE_MAX_AGE_MS,
  now: () => number = Date.now,
) {
  let snapshot: Snapshot | null = null;
  let inflight: Promise<Snapshot> | null = null;

  const isFresh = (s: Snapshot, live: Set<string>, rows: Set<string>): boolean =>
    now() - s.fetchedAt < maxAgeMs &&
    [...s.liveIds].every((id) => live.has(id)) &&
    [...rows].every((id) => s.rowIds.has(id));

  /** `fetch` の失敗は throw し、控えは残さない(次の呼び出しで引き直す)。 */
  return async function read(
    live: readonly ListedAgentLike[],
    rowIds: readonly string[],
    fetch: () => Promise<ListedAgentLike[]>,
  ): Promise<ListedAgentLike[]> {
    const liveIds = new Set(live.map((agent) => String(agent.id ?? "")));
    const rows = new Set(rowIds);
    let current = snapshot;
    if (!current || !isFresh(current, liveIds, rows)) {
      inflight ??= fetch()
        .then((agents) => {
          snapshot = { agents, liveIds, rowIds: rows, fetchedAt: now() };
          return snapshot;
        })
        .finally(() => {
          inflight = null;
        });
      current = await inflight;
    }
    return current.agents.filter((agent) => !liveIds.has(String(agent.id ?? "")));
  };
}
