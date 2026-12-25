/**
 * サイドバーの行の札と、同じ時刻の実際の状態(`paseo ls`)の食い違いを数える。
 *   node --import tsx dev/sidebar-live-check.ts [--times 3] [--interval 120]
 * 画面を開いたまま打つ(行の控えは画面の取得のたびに更新される。古ければ「測れない」で終了2)。
 * 終了コード: 0=食い違い0件 / 1=食い違いあり / 2=測れない。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { resolveConfirmBoxDir } from "../server/box.js";
import { readChildThreads } from "../server/child-threads.js";
import { readSidebarNotes } from "../server/notes.js";
import { SIDEBAR_SNAPSHOT_FILE } from "../server/sidebar-snapshot.js";
import { findMismatches } from "../server/sidebar-mismatch.js";
import { buildUpperRows, indexImplementationNotes } from "../shared/sidebar-rows.js";

const MAX_AGE_MS = 45_000;

function arg(name: string, fallback: number): number {
  const i = process.argv.indexOf(`--${name}`);
  const v = i >= 0 ? Number(process.argv[i + 1]) : fallback;
  return Number.isFinite(v) && v >= 0 ? v : fallback;
}

const times = Math.max(1, arg("times", 3));
const interval = arg("interval", 120);
async function main(): Promise<void> {
  let worst = 0;
  for (let n = 1; n <= times; n++) {
    if (n > 1) await sleep(interval * 1000);
    try {
      const dir = resolveConfirmBoxDir();
      const snap = JSON.parse(fs.readFileSync(path.join(dir, SIDEBAR_SNAPSHOT_FILE), "utf8"));
      const agents = JSON.parse(
        execFileSync("paseo", ["ls", "-g", "--json"], { encoding: "utf8", timeout: 30_000 }),
      );
      const age = Date.now() - snap.generatedAt;
      if (age > MAX_AGE_MS)
        throw new Error(
          `行の控えが古い(${Math.round(age / 1000)}秒前)。サイドバーを開いて打ち直す`,
        );
      const notes = readSidebarNotes().notes;
      const rows = buildUpperRows(snap.threads, indexImplementationNotes(notes));
      // 「行が無い」は、行を落とす前の台帳と比べる(サーバーが落とした分も見つける)。
      const registry = readChildThreads(dir, [], new Set(), new Set(), true);
      const found = findMismatches(rows, registry, agents);
      if (found.compared === 0 || found.unknown > found.compared)
        throw new Error(`照合できた行が少ない(照合=${found.compared} 取れない=${found.unknown})`);
      console.log(
        `[${n}/${times}] ${new Date().toISOString()} 行=${rows.length} 食い違い=${found.mismatches.length} 状態が取れない=${found.unknown}`,
      );
      for (const line of found.mismatches) console.log(`  ${line}`);
      if (found.mismatches.length > 0) worst = Math.max(worst, 1);
    } catch (error) {
      console.log(`[${n}/${times}] 測れない: ${(error as Error).message}`);
      worst = 2;
    }
  }
  process.exit(worst);
}

void main();
