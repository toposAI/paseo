/**
 * 画面へ返した行の控え。`dev/sidebar-live-check.ts` が「画面の行」と実際の状態を突き合わせるのに使う。
 * 書けなくても一覧は止めない。
 */
import fs from "node:fs";
import path from "node:path";
import type { ChildThread } from "../shared/child-threads.js";

export const SIDEBAR_SNAPSHOT_FILE = "sidebar_rows_last.json";

export function writeSidebarSnapshot(dir: string, threads: readonly ChildThread[]): void {
  const target = path.join(dir, SIDEBAR_SNAPSHOT_FILE);
  const tmp = `${target}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify({ generatedAt: Date.now(), threads }), "utf8");
    fs.renameSync(tmp, target);
  } catch (error) {
    console.warn(`[child-threads] 行の控えを書けません: ${(error as Error).message}`);
  }
}
