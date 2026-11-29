/**
 * 子スレ登録簿の24時間アーカイブ(`child_threads.archive-<年月>.json`)も合わせて読む入口。
 * 書き手は Python の `antigravity/utils/registry_archive.py`。同じ合わせ方(新しい月が勝ち、本体が最優先)。
 * アーカイブは変わったときだけ読み直し、要る欄だけを持つ。
 */
import fs from "node:fs";
import path from "node:path";

const ARCHIVE_NAME = /^child_threads\.archive-\d+\.json$/;
const KEPT_FIELDS = [
  "agent_id",
  "title",
  "parent_agent_id",
  "parent_title",
  "archived",
  "status",
  "updated_at",
] as const;

type Row = Record<string, unknown>;

let cache: { key: string; rows: Map<string, Row> } | null = null;

function archiveFiles(dir: string): string[] {
  try {
    return fs
      .readdirSync(dir)
      .filter((n) => ARCHIVE_NAME.test(n))
      .sort()
      .map((n) => path.join(dir, n));
  } catch {
    return [];
  }
}

function rowsOf(file: string): Row[] {
  const raw = JSON.parse(fs.readFileSync(file, "utf8")) as { threads?: unknown };
  return Array.isArray(raw?.threads)
    ? raw.threads.filter((r): r is Row => !!r && typeof r === "object")
    : [];
}

/** アーカイブの変化を表す印(控えの鍵に使う)。 */
export function registryArchiveKey(dir: string): string {
  return archiveFiles(dir)
    .map((f) => {
      const st = fs.statSync(f);
      return `${f}:${st.size}:${st.mtimeMs}:${st.ino}`;
    })
    .join("|");
}

function archivedRows(dir: string): Map<string, Row> {
  const key = registryArchiveKey(dir);
  if (cache?.key === key) return cache.rows;
  const rows = new Map<string, Row>();
  for (const f of archiveFiles(dir)) {
    for (const r of rowsOf(f)) {
      const id = typeof r.agent_id === "string" ? r.agent_id : "";
      if (id) rows.set(id, Object.fromEntries(KEPT_FIELDS.map((k) => [k, r[k]])));
    }
  }
  cache = { key, rows };
  return rows;
}

/**
 * 本体の行 + 本体に無いアーカイブの行。本体やアーカイブが読めなければ例外
 * (呼び手は今までどおり「読めなければ空」に倒す)。
 */
export function readRegistryRows(dir: string, mainFile: string): Row[] {
  const main = rowsOf(path.join(dir, mainFile));
  const old = archivedRows(dir);
  if (old.size === 0) return main;
  const have = new Set(main.map((r) => r.agent_id));
  return [...[...old].filter(([id]) => !have.has(id)).map(([, r]) => r), ...main];
}
