/** 画面の行と `paseo ls` の状態の食い違いを数える(`dev/sidebar-live-check.ts` の判定部)。 */

export interface CheckRow {
  statusLabel: string;
  thread: { agentId: string; title: string; stateDot?: string | null };
}

export function findMismatches(
  rows: readonly CheckRow[],
  registry: readonly { agentId: string; title: string }[],
  agents: readonly { id?: string; status?: string }[],
): { mismatches: string[]; unknown: number; compared: number } {
  const live = new Map(agents.map((a) => [a.id ?? "", a.status ?? ""]));
  const shown = new Set(rows.map((r) => r.thread.agentId));
  const mismatches: string[] = [];
  let unknown = 0;
  const line = (id: string, title: string, what: string) =>
    `${id.slice(0, 8)} ${what} ${title.slice(0, 40)}`;
  for (const r of rows) {
    const { agentId, title, stateDot } = r.thread;
    const status = live.get(agentId);
    if (!status) {
      unknown += 1;
      continue;
    }
    const running = status === "running" || status === "initializing";
    // 承認待ちは `paseo ls` では running のまま。行の点が承認待ちなら「判断待ち」で合っている。
    const ok = running
      ? r.statusLabel === "実装中" || stateDot === "needs_input"
      : r.statusLabel !== "実装中";
    if (!ok) mismatches.push(line(agentId, title, `札=${r.statusLabel} 実際=${status}`));
  }
  for (const t of registry) {
    const status = live.get(t.agentId);
    if (status === "running" && !shown.has(t.agentId))
      mismatches.push(line(t.agentId, t.title, "動いているのに行が無い"));
  }
  return { mismatches, unknown, compared: rows.length - unknown };
}
