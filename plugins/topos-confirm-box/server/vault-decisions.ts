/**
 * 判断項目の出所を Vault の判断ノート(`05_Projects/ToposAI/ユーザー判断/j-*.md`)に一本化する。
 *
 * 正本は Vault の判断ノート(2026-10-22 ユーザー決定)。確認箱の画面は以前、箱の
 * `events-*.jsonl` と `pending_user_decisions.jsonl` だけを読んでいたため、Vault で
 * answered/superseded にしても画面から消えなかった(2026-10-24 調査)。
 *
 * - 読み: `state: open | waiting_materials` のノートだけを判断項目にする(answered/superseded/
 *   deferred は出さない)。
 * - 書き: 画面で答えたら、同じノートの frontmatter と「回答原文」を更新する。**書き先は
 *   Obsidian 本体のみ**。バックアップ(`Obsidian-Git`)配下は読みも書きも拒否する。
 * - 箱側の既存 judgment 行(旧項目)は画面に出さない。消さず、読み込み時に隠すだけ(復元可能)。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ConfirmBoxItem, ConfirmBoxOption } from "../shared/contract.js";
import { isLegacyOptionItem } from "../shared/contract.js";
import { isBackupPath, resolveVaultDir } from "./notes.js";
import { coordinatorStateDir, readDomainCoordinators } from "./coordinator-threads.js";
import { resolveCardDestination, EMPTY_ROUTING } from "./card-destination.js";
import type { RegistryEntry, RoutingContext } from "./card-destination.js";
import { CHILD_THREADS_FILE } from "./child-threads.js";
import { readRegistryRows, registryArchiveKey } from "./registry-archive.js";
import { resolveConfirmBoxDir } from "./box.js";
import { BACKGROUND_MAX, SUMMARY_MAX, SUBJECT_MAX, normalizePriority } from "./normalize.js";

import { VAULT_DECISION_SOURCE } from "../shared/judgment-open.js";
import { isUiFinalCheck } from "../shared/ui-final-check.js";

export { VAULT_DECISION_SOURCE };
export const VAULT_KEY_PREFIX = "vault:";
const DECISION_SUBDIR = path.join("05_Projects", "ToposAI", "ユーザー判断");
const NOTE_FILE = /^j-[0-9A-Za-z][0-9A-Za-z-]*\.md$/;
const NOTE_ID = /^j-[0-9A-Za-z][0-9A-Za-z-]*$/;
const MAX_NOTES = 1000;
const MAX_BYTES = 256 * 1024;
const SHOWN_STATES = new Set(["open", "waiting_materials"]);
/** 決定済みとして「決定済みも表示」に出す状態(却下は superseded + rejected_at)。 */
const DECIDED_LIMIT = 300;

/** frontmatter の `answered_at`/`rejected_at`(`YYYY-MM-DD HH:MM:SS+09:00` か ISO)を ms へ。読めなければ null。 */
export function parseDecidedAt(front: Record<string, string>): number | null {
  const raw = (front.answered_at || front.rejected_at || "").trim();
  if (!raw) return null;
  const ms = Date.parse(raw.replace(" ", "T"));
  return Number.isFinite(ms) ? ms : null;
}

/** 判断ノートのディレクトリ。バックアップ配下なら throw(読みも書きもしない)。 */
export function resolveDecisionDir(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.TOPOS_CONFIRM_BOX_DECISION_NOTE_DIR?.trim();
  const dir = override ? override : path.join(resolveVaultDir(env), DECISION_SUBDIR);
  if (isBackupPath(dir)) {
    throw new Error(`バックアップは読みません(書込禁止の一方向同期先): ${dir}`);
  }
  return dir;
}

/** 画面側の判断項目の出所を Vault に一本化するか。`TOPOS_CONFIRM_BOX_VAULT_SOURCE=0` で旧挙動。 */
export function vaultSourceEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.TOPOS_CONFIRM_BOX_VAULT_SOURCE !== "0";
}

// ---------------------------------------------------------------- パース

interface Parsed {
  front: Record<string, string>;
  body: string;
}

function splitFrontmatter(text: string): Parsed | null {
  const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(
    text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n"),
  );
  if (!m) return null;
  const front: Record<string, string> = {};
  for (const line of m[1].split("\n")) {
    const kv = /^([A-Za-z_]+):\s*(.*)$/.exec(line);
    if (kv) front[kv[1]] = kv[2].trim().replace(/^(["'])(.*)\1$/, "$2");
  }
  return { front, body: m[2] };
}

function section(body: string, heading: string): string {
  const re = new RegExp(`^##\\s+${heading}[^\\n]*\\n([\\s\\S]*?)(?=^##\\s|(?![\\s\\S]))`, "m");
  const m = re.exec(body);
  return m ? m[1].trim() : "";
}

/**
 * 「a 〜 / b 〜(推奨)」を選択肢へ。2つ未満しか取れなければ空(チャットでだけ答える項目)。
 * id は a〜f の1文字に加え、英小文字の短い名前(`both` `reflect_only` `rework` など)も受ける。
 * 以前は a〜f だけで、バグ報告の承認ノート(`both 両方承認 / reflect_only … / rework … / reject …`)が
 * 「選択肢なし」と読まれ、箱から直接答えられなかった(2026-10-27)。
 */
export function parseOptions(text: string): {
  options: ConfirmBoxOption[];
  recommended: string | null;
} {
  const options: ConfirmBoxOption[] = [];
  let recommended: string | null = null;
  const firstLine = text.split("\n")[0] ?? "";
  for (const part of firstLine.split(/\s\/\s/)) {
    const m = /^([a-z][a-z0-9_]{0,23})\s+(.+)$/.exec(part.trim());
    if (!m) continue;
    const raw = m[2].trim();
    if (/推奨/.test(raw)) recommended = m[1];
    const label = raw
      .replace(/[(（]推奨[^)）]*[)）]/g, "")
      .replace(/[=＝]\s*推奨/g, "")
      .trim();
    options.push({ id: m[1], label: label || raw });
  }
  if (options.length < 2) return { options: [], recommended: null };
  return { options, recommended };
}

/** frontmatter の単一キー `thread_id:` / `thread:` / `agent_id:`(投函側が名指ししたスレ)。無ければ null。 */
export function parseThreadId(text: string): string | null {
  const m = /^---\n([\s\S]*?)\n---/.exec(text.replace(/^﻿/, "").replace(/\r\n/g, "\n"));
  if (!m) return null;
  for (const key of ["thread_id", "thread", "agent_id"]) {
    const line = new RegExp(`^${key}:\\s*(\\S+)\\s*$`, "m").exec(m[1]);
    const value = line?.[1]?.replace(/^(["'])(.*)\1$/, "$2");
    if (value && value !== "null") return value;
  }
  return null;
}

/** frontmatter の `threads:` リスト(`- <agent id>`)。 */
export function parseThreads(text: string): string[] {
  const m = /^---\n([\s\S]*?)\n---/.exec(text.replace(/^﻿/, "").replace(/\r\n/g, "\n"));
  if (!m) return [];
  const lines = m[1].split("\n");
  const at = lines.findIndex((l) => /^threads:\s*$/.test(l));
  if (at < 0) return [];
  const out: string[] = [];
  for (let i = at + 1; i < lines.length; i += 1) {
    const li = /^\s*-\s+(\S+)\s*$/.exec(lines[i]);
    if (!li) break;
    out.push(li[1].replace(/^(["'])(.*)\1$/, "$2"));
  }
  return out;
}

/** 登録簿 `child_threads.json` を宛先決めの材料にする。読めなければ空(=未登録扱いで領域推定へ落ちる)。 */
export function readRegistryEntries(dir: string): RegistryEntry[] {
  try {
    const str = (v: unknown): string => (typeof v === "string" ? v : "");
    return readRegistryRows(dir, CHILD_THREADS_FILE).flatMap((o: Record<string, unknown>) => {
      const agentId = str(o?.agent_id);
      if (!agentId) return [];
      return [
        {
          agentId,
          title: str(o.title),
          parentAgentId: str(o.parent_agent_id) || null,
          parentTitle: str(o.parent_title) || null,
          archived: o.archived === true,
          status: str(o.status),
          updatedAt: Number(o.updated_at) || 0,
        },
      ];
    });
  } catch {
    return [];
  }
}

let registryCache: { key: string; rows: RegistryEntry[] } | null = null;
let routingCache: { key: string; value: RoutingContext } | null = null;

/** 振り先の材料。登録簿(約10MB)は変わったときだけ読む。中身が同じなら同じ物を返す。 */
export function readRoutingContext(env: NodeJS.ProcessEnv = process.env): RoutingContext {
  const dir = resolveConfirmBoxDir(env);
  let mark = `${dir}:-`;
  try {
    const st = fs.statSync(path.join(dir, CHILD_THREADS_FILE));
    mark = `${dir}:${st.size}:${st.mtimeMs}:${st.ino}:${registryArchiveKey(dir)}`;
  } catch {
    // 無い
  }
  if (registryCache?.key !== mark) {
    registryCache = { key: mark, rows: readRegistryEntries(dir) };
  }
  const domainCoordinators = readDomainCoordinators(coordinatorStateDir(env));
  const key = `${mark}|${JSON.stringify(domainCoordinators)}`;
  if (routingCache?.key !== key) {
    routingCache = { key, value: { registry: registryCache.rows, domainCoordinators } };
  }
  return routingCache.value;
}

interface NoteCache {
  stamp: string;
  text: string;
  claimKeys: string[];
  routing: RoutingContext;
  item: ConfirmBoxItem | null;
}
/** 判断ノート1件の控え(ファイル名+更新時刻+大きさが同じなら読み直さない)。 */
const noteCache = new Map<string, NoteCache>();
let noteReads = 0;
/** 試験用: 判断ノートを実際に読んだ回数。 */
export function vaultNoteReads(): number {
  return noteReads;
}

/** 控えの物は渡さない(呼び手の書き換えが次の読みへ漏れる)。 */
function copyOf(item: ConfirmBoxItem | null): ConfirmBoxItem | null {
  return item ? { ...item } : null;
}

function readNote(full: string, st: fs.Stats, routing: RoutingContext): NoteCache {
  const mark = `${st.size}:${st.mtimeMs}:${st.ctimeMs}:${st.ino}`;
  const hit = noteCache.get(full);
  if (hit && hit.stamp === mark) {
    if (hit.routing !== routing) {
      // 振り先の材料が変わった: 本文は読み直さず組み直すだけ
      hit.item = parseDecisionNote(hit.text, st.mtimeMs, routing);
      hit.routing = routing;
    }
    return hit;
  }
  const text = fs.readFileSync(full, "utf8");
  noteReads += 1;
  const next = {
    stamp: mark,
    text,
    claimKeys: claimableKeys(text),
    routing,
    item: parseDecisionNote(text, st.mtimeMs, routing),
  };
  noteCache.set(full, next);
  return next;
}

function isDecided(stateName: string, rejectedAt: string | undefined): boolean {
  return stateName === "answered" || (stateName === "superseded" && !!rejectedAt);
}

function noteSummary(stateName: string, rawMaterials: string | undefined, background: string) {
  if (stateName !== "waiting_materials") {
    return background.split("\n").find((l) => l.trim()) ?? "";
  }
  const materials = rawMaterials && rawMaterials !== "null" ? rawMaterials : "";
  return `【材料待ち】${materials || "材料が揃うのを待っています"}`;
}

function parseSubrank(raw: string | undefined): number {
  return /^-?\d+$/.test(raw ?? "") ? Number(raw) : 0;
}

export function parseDecisionNote(
  text: string,
  mtimeMs: number,
  routing: RoutingContext = EMPTY_ROUTING,
): ConfirmBoxItem | null {
  const parsed = splitFrontmatter(text);
  if (!parsed) return null;
  const { front, body } = parsed;
  const id = front.id;
  if (!id || !NOTE_ID.test(id)) return null;
  const stateName = (front.state ?? "").toLowerCase();
  // 決定済み(answered / 却下の superseded)も項目にする。state は approved、決めた時刻を decidedAt に載せる。
  const decided = isDecided(stateName, front.rejected_at);
  if (!SHOWN_STATES.has(stateName) && !decided) return null;
  const title = /^#\s+(.+)$/m.exec(body)?.[1].trim() ?? id;
  const background = section(body, "背景");
  const { options, recommended } = parseOptions(section(body, "選択肢と推奨"));
  const summary = noteSummary(stateName, front.materials, background);
  const key = `${VAULT_KEY_PREFIX}${id}`;
  const threads = parseThreads(text);
  const destination = resolveCardDestination(
    threads,
    `${id} ${title} ${parseLegacyKeys(text).join(" ")}`,
    routing,
  );
  return {
    id: `pending:${key}`,
    kind: "pending",
    priority: normalizePriority(front.priority),
    subrank: parseSubrank(front.subrank),
    group: null,
    subject: title.slice(0, SUBJECT_MAX),
    summary: summary.slice(0, SUMMARY_MAX),
    background: background.slice(0, BACKGROUND_MAX),
    source: VAULT_DECISION_SOURCE,
    threadRef: destination.id ? { kind: "paseo_agent", id: destination.id } : null,
    // 投函元のスレが分かっているノートだけ、「スレを開く」を投函元へ向ける(`threadRef` は答えるスレ=親)。
    threadId: parseThreadId(text) ?? threads[0] ?? null,
    answerLabel: destination.label,
    stoppedCount: 0,
    options,
    recommended,
    state: decided ? "approved" : "new",
    urgency: "normal",
    judgment: true,
    key,
    agentId: null,
    workspaceId: null,
    ts: Math.floor(mtimeMs),
    ...(decided ? { decidedAt: parseDecidedAt(front) ?? Math.floor(mtimeMs) } : {}),
  };
}

export interface VaultDecisionRead {
  items: ConfirmBoxItem[];
  /** 決定済み(answered / 却下)のノート。state は approved。決めた時刻の新しい順で上限あり。 */
  decided: ConfirmBoxItem[];
  /** 画面に出す理由のある失敗(ディレクトリが読めない等)。無ければ null。 */
  error: string | null;
  dir: string;
  /** 読めずに出せなかったノート(件数だけ画面の状態表示に出す。無言で欠落させない)。 */
  skipped: { name: string; reason: string }[];
  /**
   * `waiting_materials`(AI側が材料を集めている最中)のノート数。ユーザーが答える項目ではないので
   * 判断タブには出さず、件数だけ状態表示に出す(2026-10-24: 画面18件のうち材料待ち3件はユーザー判断でなかった)。
   */
  waiting: number;
  /**
   * どの状態のノートでも、frontmatter の `legacy_keys` に入っている箱側の key。箱へ投函された判断は
   * Vault ノート化(deposit→ノート)されると、箱側の行を画面に出さない(併存をやめて一本化)。
   */
  claimedKeys: string[];
  /** legacy_keys の箱側 key → そのノート由来項目の key(UFC 行を残すとき、ノート側の項目を除くのに使う)。 */
  claimedBy: Record<string, string>;
}

/**
 * frontmatter の `legacy_keys` を key の配列へ。`[a, b]`(インライン)と YAML リスト
 * (`legacy_keys:` の次行以降に `- a`。Vault 側の整形処理がこの形に書き換えることがある)の両方を読む。
 */
export function parseLegacyKeys(text: string): string[] {
  const m = /^---\n([\s\S]*?)\n---/.exec(text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n"));
  if (!m) return [];
  const unq = (k: string) => k.trim().replace(/^(["'])(.*)\1$/, "$2");
  const lines = m[1].split("\n");
  const at = lines.findIndex((l) => l.startsWith("legacy_keys:"));
  if (at < 0) return [];
  const rest = lines[at].replace(/^legacy_keys:\s*/, "").trim();
  const inline = /^\[(.*)\]$/.exec(rest);
  if (inline) return inline[1].split(",").map(unq).filter(Boolean);
  const out: string[] = [];
  for (let i = at + 1; i < lines.length; i += 1) {
    const li = /^\s*-\s+(.+)$/.exec(lines[i]);
    if (!li) break;
    out.push(unq(li[1]));
  }
  return out.filter(Boolean);
}

/** 状態を問わず legacy_keys を集める(answered/superseded でも箱側の行は復活させない)。
 * ただし state が読めない壊れたノートは claim しない(箱の行だけ隠れて判断が消えるのを防ぐ)。 */
function claimableKeys(text: string): string[] {
  return splitFrontmatter(text)?.front.state ? parseLegacyKeys(text) : [];
}

/** 窓口が出せない印の窓口名(`judgment_window.py` の CONSULT_WINDOW / PARK_WINDOW)。 */
const HELD_WINDOWS = new Set(["consulting", "escalated"]);

/**
 * 判断窓口の台帳(`claims.json`)から、裏方が検討中・保留中の判断ノートを {note id → 理由} で返す。
 * 窓口A/A'/Bが持っている件・記録中の件は対象外(それは窓口が出している/答えを書いている最中)。
 * 読めない時は空(=従来どおり全部数える。保留が見えないだけで、判断が画面から消えることはない)。
 */
export function readHeldNotes(
  env: NodeJS.ProcessEnv = process.env,
  nowMs: number = Date.now(),
): Map<string, string> {
  const held = new Map<string, string>();
  try {
    const override = env.TOPOS_JUDGMENT_WINDOW_DIR?.trim();
    const dir = override
      ? override
      : path.join(os.homedir(), ".local/state/toposai/judgment_window");
    const claims = JSON.parse(fs.readFileSync(path.join(dir, "claims.json"), "utf8")) as Record<
      string,
      { window?: string; expires_at?: number; hold_reason?: string } | null
    >;
    for (const [id, c] of Object.entries(claims)) {
      if (!c) continue;
      const why0 = (c.hold_reason ?? "").trim();
      // 保留理由つきは窓口側(`judgment_window.py` の claim_next の `held`)が期限・窓口名に関わらず出さない
      // (期限切れの印も台帳に残る)ので、同じ条件で数えない。理由なしは検討中/回し中の有効な印だけ。
      if (!why0) {
        if (!HELD_WINDOWS.has(c.window ?? "")) continue;
        if (!(Number(c.expires_at ?? 0) * 1000 > nowMs)) continue;
      }
      const why = (c.hold_reason ?? "").replace(/\s+/g, " ").trim();
      held.set(id, why ? `保留中: ${why.slice(0, 40)}` : "裏方で検討中");
    }
  } catch {
    // 台帳が無い/壊れている: 保留は不明として扱う
  }
  return held;
}

interface NoteTally {
  items: ConfirmBoxItem[];
  decided: ConfirmBoxItem[];
  skipped: { name: string; reason: string }[];
  seen: Set<string>;
  claimed: Set<string>;
  claimedBy: Record<string, string>;
  waiting: number;
}

/** `readNote` の非同期版(控えは共有する)。Vault の open が固まってもイベントループを止めない。 */
async function readNoteAsync(
  full: string,
  st: fs.Stats,
  routing: RoutingContext,
): Promise<NoteCache> {
  const mark = `${st.size}:${st.mtimeMs}:${st.ctimeMs}:${st.ino}`;
  const hit = noteCache.get(full);
  if (hit && hit.stamp === mark) {
    if (hit.routing !== routing) {
      hit.item = parseDecisionNote(hit.text, st.mtimeMs, routing);
      hit.routing = routing;
    }
    return hit;
  }
  const text = await fs.promises.readFile(full, "utf8");
  noteReads += 1;
  const next: NoteCache = {
    stamp: mark,
    text,
    claimKeys: claimableKeys(text),
    routing,
    item: parseDecisionNote(text, st.mtimeMs, routing),
  };
  noteCache.set(full, next);
  return next;
}

/** `collectNote` の非同期版。集計の規則は同一。 */
async function collectNoteAsync(
  tally: NoteTally,
  dir: string,
  name: string,
  routing: RoutingContext,
  heldNotes: ReadonlyMap<string, string>,
): Promise<void> {
  const { items, decided, skipped, seen, claimed, claimedBy } = tally;
  const full = path.join(dir, name);
  const st = await fs.promises.stat(full);
  if (!st.isFile() || st.size > MAX_BYTES) {
    skipped.push({ name, reason: "ファイルでない/大きすぎる" });
    return;
  }
  const { text, claimKeys, item: cached } = await readNoteAsync(full, st, routing);
  for (const k of claimKeys) claimed.add(k);
  const item = copyOf(cached);
  if (!item) return;
  if (
    `${(item.key ?? "").slice(VAULT_KEY_PREFIX.length)}.md` !== name ||
    seen.has(item.key ?? "")
  ) {
    skipped.push({ name, reason: "id がファイル名と違う/重複" });
    return;
  }
  seen.add(item.key ?? "");
  if (item.state === "approved") {
    decided.push(item);
    return;
  }
  for (const k of claimKeys) claimedBy[k] = item.key ?? "";
  if (/^waiting_materials$/i.test(splitFrontmatter(text)?.front.state ?? "")) {
    tally.waiting += 1;
    return;
  }
  const onHold = heldNotes.get(name.replace(/\.md$/, ""));
  items.push(onHold ? { ...item, onHold } : item);
}

/** ノート1件を読んで集計へ入れる。読めないときは投げる(呼び手が skipped に数える)。 */
function collectNote(
  tally: NoteTally,
  dir: string,
  name: string,
  routing: RoutingContext,
  heldNotes: ReadonlyMap<string, string>,
): void {
  const { items, decided, skipped, seen, claimed, claimedBy } = tally;
  const full = path.join(dir, name);
  const st = fs.statSync(full);
  if (!st.isFile() || st.size > MAX_BYTES) {
    skipped.push({ name, reason: "ファイルでない/大きすぎる" });
    return;
  }
  const { text, claimKeys, item: cached } = readNote(full, st, routing);
  for (const k of claimKeys) claimed.add(k);
  const item = copyOf(cached);
  if (!item) return; // open/waiting_materials 以外・frontmatter なしは対象外(欠落ではない)
  // ファイル名と id が違うノートは、回答の書き先が別ノートになるので出さない
  if (
    `${(item.key ?? "").slice(VAULT_KEY_PREFIX.length)}.md` !== name ||
    seen.has(item.key ?? "")
  ) {
    skipped.push({ name, reason: "id がファイル名と違う/重複" });
    return;
  }
  seen.add(item.key ?? "");
  if (item.state === "approved") {
    decided.push(item); // 決定済み。claim も材料待ちの数にも入れない(従来どおり)
    return;
  }
  for (const k of claimKeys) claimedBy[k] = item.key ?? "";
  if (/^waiting_materials$/i.test(splitFrontmatter(text)?.front.state ?? "")) {
    tally.waiting += 1;
    return;
  }
  const onHold = heldNotes.get(name.replace(/\.md$/, ""));
  items.push(onHold ? { ...item, onHold } : item);
}

/** 判断ノートを読む。**例外を投げない**(読めない時は error に理由を入れる)。 */
export function readVaultDecisions(env: NodeJS.ProcessEnv = process.env): VaultDecisionRead {
  let dir = "";
  try {
    dir = resolveDecisionDir(env);
    const names = fs
      .readdirSync(dir)
      .filter((n) => NOTE_FILE.test(n))
      .sort()
      .toReversed() // 上限を超えたら古い(日付の小さい)ノートから落とす
      .slice(0, MAX_NOTES);
    const routing = readRoutingContext(env);
    const heldNotes = readHeldNotes(env);
    const items: ConfirmBoxItem[] = [];
    const decided: ConfirmBoxItem[] = [];
    const skipped: { name: string; reason: string }[] = [];
    const seen = new Set<string>();
    const claimed = new Set<string>();
    const claimedBy: Record<string, string> = {};
    const tally: NoteTally = { items, decided, skipped, seen, claimed, claimedBy, waiting: 0 };
    for (const name of names) {
      try {
        collectNote(tally, dir, name, routing, heldNotes);
      } catch {
        skipped.push({ name, reason: "読めない" });
      }
    }
    decided.sort((a, b) => (b.decidedAt ?? b.ts) - (a.decidedAt ?? a.ts));
    return {
      items,
      decided: decided.slice(0, DECIDED_LIMIT),
      error: null,
      dir,
      skipped,
      waiting: tally.waiting,
      claimedKeys: [...claimed],
      claimedBy,
    };
  } catch (error) {
    return failedRead(dir, error);
  }
}

/**
 * 非同期版の読み取り。フォルダの列挙も各ノートの読みも `fs.promises` で行うため、
 * Vault のストレージが固まっても(2026-12-14: `~/Documents` の open がカーネルで止まり
 * `readdirSync` がイベントループごと固めた)他の応答を巻き込まない。失敗・固まりは
 * 呼び手側の時間切れで劣化応答に倒せるよう、ここでは pending のまま残ることもある。
 * 規則は同期版と同一。
 */
export async function readVaultDecisionsAsync(
  env: NodeJS.ProcessEnv = process.env,
): Promise<VaultDecisionRead> {
  let dir = "";
  try {
    dir = resolveDecisionDir(env);
    const names = (await fs.promises.readdir(dir))
      .filter((n) => NOTE_FILE.test(n))
      .sort()
      .toReversed()
      .slice(0, MAX_NOTES);
    const routing = readRoutingContext(env);
    const heldNotes = readHeldNotes(env);
    const items: ConfirmBoxItem[] = [];
    const decided: ConfirmBoxItem[] = [];
    const skipped: { name: string; reason: string }[] = [];
    const seen = new Set<string>();
    const claimed = new Set<string>();
    const claimedBy: Record<string, string> = {};
    const tally: NoteTally = { items, decided, skipped, seen, claimed, claimedBy, waiting: 0 };
    for (const name of names) {
      try {
        await collectNoteAsync(tally, dir, name, routing, heldNotes);
      } catch {
        skipped.push({ name, reason: "読めない" });
      }
    }
    decided.sort((a, b) => (b.decidedAt ?? b.ts) - (a.decidedAt ?? a.ts));
    return {
      items,
      decided: decided.slice(0, DECIDED_LIMIT),
      error: null,
      dir,
      skipped,
      waiting: tally.waiting,
      claimedKeys: [...claimed],
      claimedBy,
    };
  } catch (error) {
    return failedRead(dir, error);
  }
}

function failedRead(dir: string, error: unknown): VaultDecisionRead {
  return {
    items: [],
    decided: [],
    error: (error as Error).message,
    dir,
    skipped: [],
    waiting: 0,
    claimedKeys: [],
    claimedBy: {},
  };
}

// ---------------------------------------------------------------- 箱側の旧judgment行を隠す

/**
 * 切替時刻(2026-10-24 18:00 JST)。これより前に箱へ入った judgment 行だけを旧項目として隠す。
 * 以降に投函された判断(confirm_box_deposit が今も箱へ書く)は Vault にノートが無くても見せる
 * (全隠しにすると新規の判断が誰にも見えなくなる: 出口レビュー round1 指摘4)。
 */
export const LEGACY_CUTOVER_MS = 1792832436000;

/** 画面に出さない箱側の判断行か。Vault 出所の項目・permit(Paseo の承認待ち)・切替後の投函は対象外。 */
export function isHiddenLegacyJudgment(item: ConfirmBoxItem): boolean {
  if (item.kind === "permit" || item.source === VAULT_DECISION_SOURCE) return false;
  if (item.ts >= LEGACY_CUTOVER_MS) return false;
  return item.judgment === true || isLegacyOptionItem(item);
}

/**
 * ノートが claim していても箱側の行を残すか。ノート由来のカードは画像を持てないので、
 * 画像つきの行(UI確認のスクショ等)はノートに置き換えず箱側のまま出す。UFC 行も同じ理由で残す。
 * 「箱側の行で答えたときにノートも閉じる」判定(`answerClaimingNote`)も同じ条件を使う。
 */
export function keepsBoxRow(item: {
  subject: string;
  group: string | null;
  options: readonly { id: string }[];
  images?: readonly unknown[];
}): boolean {
  return isUiFinalCheck(item) || (item.images?.length ?? 0) > 0;
}

/** Vault を読めなかった(`vaultFailed`)ときは旧行を隠さない(空表示にしない)。 */
export function applyVaultSource(
  boxItems: readonly ConfirmBoxItem[],
  vaultItems: readonly ConfirmBoxItem[],
  vaultFailed = false,
  claimedKeys: readonly string[] = [],
  claimedBy: Readonly<Record<string, string>> = {},
): { items: ConfirmBoxItem[]; hidden: ConfirmBoxItem[] } {
  const hidden: ConfirmBoxItem[] = [];
  const kept: ConfirmBoxItem[] = [];
  const claimed = new Set(claimedKeys);
  // 「UIの最終チェック」と画像つきの行は箱側でしか描けない(ノート由来のカードは画像を持たない)ので、
  // ノートがあっても箱側を残し、同じ判断のノート由来の項目を除く
  const dropVaultKeys = new Set<string>();
  for (const item of boxItems) {
    // Vault にノートがある(legacy_keys)判断は箱側の行を出さない。permit は対象外
    const claimedByNote =
      item.kind !== "permit" && item.judgment === true && !!item.key && claimed.has(item.key);
    // ノートがまだ open/waiting(claimedBy にある)ときだけ残す。answered のノートの箱行は従来どおり隠す
    const noteKey = claimedBy[item.key ?? ""];
    if (!vaultFailed && claimedByNote && noteKey && item.kind === "box" && keepsBoxRow(item)) {
      kept.push(item);
      dropVaultKeys.add(noteKey);
    } else if (!vaultFailed && (claimedByNote || isHiddenLegacyJudgment(item))) hidden.push(item);
    else kept.push(item);
  }
  const vaultKept = vaultItems.filter((v) => !dropVaultKeys.has(v.key ?? ""));
  return { items: [...kept, ...vaultKept], hidden };
}

// ---------------------------------------------------------------- 回答の書き戻し

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function stamp(now: Date): { date: string; iso: string } {
  const off = -now.getTimezoneOffset();
  const sign = off >= 0 ? "+" : "-";
  const abs = Math.abs(off);
  const date = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(
    now.getDate(),
  )} ${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
  return {
    date,
    iso: `${date}:${pad2(now.getSeconds())}${sign}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`,
  };
}

function rewriteFrontmatter(fm: string[], date: string, iso: string, reject = false): string[] {
  const out = [...fm];
  const setKey = (k: string, v: string) => {
    const i = out.findIndex((l) => l.startsWith(`${k}:`));
    if (i >= 0) out[i] = `${k}: ${v}`;
    else out.push(`${k}: ${v}`);
  };
  if (reject) {
    // 却下は「答えた」ではなく取り下げ(既存の state 語彙 superseded)。answered_at / route は触らない。
    // 子スレへの伝達(child_thread_stall_forward)は rejected_at を目印に「却下しました」を送る。
    setKey("state", "superseded");
    setKey("rejected_at", iso);
  } else {
    setKey("state", "answered");
    setKey("answered_at", iso);
    setKey("route", "chat");
  }
  // 履歴行は常に二重引用符で包む(「: 」入りの文言でも YAML が壊れない。壊れると整形処理が全キーを消す)
  const entry = `- ${JSON.stringify(
    reject ? `${date} (user: 確認箱で却下)` : `${date} (user: 確認箱で回答)`,
  )}`;
  const hi = out.findIndex((l) => l.startsWith("modified_history:"));
  if (hi < 0) return [...out, "modified_history:", entry];
  if (/^modified_history:\s*\[\s*\]\s*$/.test(out[hi])) out[hi] = "modified_history:";
  let at = hi + 1;
  while (at < out.length && /^\s*- /.test(out[at])) at += 1;
  out.splice(at, 0, entry);
  return out;
}

function answerLine(answer: VaultAnswer, date: string): string {
  const label = answer.chosenLabel ? `「${answer.chosenLabel}」` : "";
  const one = (t: string) => t.replace(/[\r\n]+/g, " ").trim();
  const chosen = answer.chosenId ? `選択 ${one(answer.chosenId)}${one(label)}` : "選択なし";
  const reason = answer.reason.trim() ? `(理由: ${one(answer.reason)})` : "";
  return `- 「${date} (確認箱): ${chosen}${reason}」`;
}

function rejectLine(comment: string, date: string): string {
  return `- 「${date} (確認箱): 却下(理由: ${comment.replace(/[\r\n]+/g, " ").trim()})」`;
}

function rewriteAnswerSection(rest: string[], line: string): string[] {
  const out = [...rest];
  const hIdx = out.findIndex((l) => /^##\s+回答原文/.test(l));
  if (hIdx < 0) return [...out, "", "## 回答原文と日時", line, ""];
  let j = hIdx + 1;
  while (j < out.length && !/^##\s/.test(out[j])) j += 1;
  const block = out.slice(hIdx + 1, j).filter((l) => l.trim() && !/^-\s*\(未回答\)/.test(l));
  out.splice(hIdx + 1, j - hIdx - 1, ...block, line, "");
  return out;
}

export interface VaultAnswer {
  /** `vault:<id>`。 */
  key: string;
  chosenId: string | null;
  chosenLabel: string | null;
  reason: string;
  /** true なら回答でなく却下: state を superseded にし、reason(コメント必須)を回答原文へ逐語で残す。 */
  reject?: boolean;
}

/**
 * 判断ノートを answered にする。書き先は判断ノートのディレクトリ内の `<id>.md` だけ。
 * すでに open/waiting_materials でなければ書かずに throw(別経路で答え済みのものを上書きしない)。
 */
export function answerVaultDecision(
  answer: VaultAnswer,
  now: Date = new Date(),
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (!answer.key.startsWith(VAULT_KEY_PREFIX)) throw new Error("Vault の判断ノートではありません");
  const id = answer.key.slice(VAULT_KEY_PREFIX.length);
  if (!NOTE_ID.test(id)) throw new Error(`判断ノートの id が不正です: ${id}`);
  const dir = resolveDecisionDir(env);
  const file = path.join(dir, `${id}.md`);
  if (path.dirname(path.resolve(file)) !== path.resolve(dir) || isBackupPath(file)) {
    throw new Error("書き込み先が判断ノートのディレクトリの外です");
  }
  // シンボリックリンク経由でバックアップへ書かない(実体パスでも判定。ノート自体のリンクも拒否)
  if (isBackupPath(fs.realpathSync(dir)) || fs.lstatSync(file).isSymbolicLink()) {
    throw new Error("書き込み先がバックアップまたはシンボリックリンクです");
  }
  const text = fs.readFileSync(file, "utf8");
  const parsed = splitFrontmatter(text);
  if (!parsed || parsed.front.id !== id) throw new Error("判断ノートの frontmatter を読めません");
  if (!SHOWN_STATES.has(parsed.front.state.toLowerCase())) {
    throw new Error(`すでに ${parsed.front.state} です(上書きしません)`);
  }
  if (answer.reject && !answer.reason.trim()) throw new Error("却下にはコメントが必要です");
  const { date, iso } = stamp(now);
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const end = lines.indexOf("---", 1);
  if (lines[0] !== "---" || end < 0) throw new Error("frontmatter の終端がありません");
  const fm = rewriteFrontmatter(lines.slice(1, end), date, iso, answer.reject === true);
  const rest = rewriteAnswerSection(
    lines.slice(end + 1),
    answer.reject ? rejectLine(answer.reason, date) : answerLine(answer, date),
  );
  const out = ["---", ...fm, "---", ...rest].join("\n");
  // 同じディレクトリへ一時ファイル→rename(途中で切れても半端なノートを残さない)
  const tmp = path.join(dir, `.${id}.md.tmp-${process.pid}`);
  fs.writeFileSync(tmp, out, { mode: 0o644 });
  try {
    const cur = fs.readFileSync(file, "utf8");
    if (cur !== text) throw new Error("書き込み中にノートが変更されました。もう一度試してください");
    fs.renameSync(tmp, file);
  } catch (error) {
    fs.rmSync(tmp, { force: true });
    throw error;
  }
  return file;
}

function resolveReopenTarget(key: string, env: NodeJS.ProcessEnv) {
  const id = key.slice(VAULT_KEY_PREFIX.length);
  if (!NOTE_ID.test(id)) throw new Error(`判断ノートの id が不正です: ${id}`);
  const dir = resolveDecisionDir(env);
  const file = path.join(dir, `${id}.md`);
  if (path.dirname(path.resolve(file)) !== path.resolve(dir) || isBackupPath(file)) {
    throw new Error("書き込み先が判断ノートのディレクトリの外です");
  }
  if (isBackupPath(fs.realpathSync(dir)) || fs.lstatSync(file).isSymbolicLink()) {
    throw new Error("書き込み先がバックアップまたはシンボリックリンクです");
  }
  return { id, dir, file };
}

function appendReopenHistory(fm: string[], date: string): void {
  const entry = `- ${JSON.stringify(`${date} (user: 確認箱で決定を戻した)`)}`;
  const hi = fm.findIndex((l) => l.startsWith("modified_history:"));
  if (hi < 0) fm.push("modified_history:", entry);
  else {
    if (/^modified_history:\s*\[\s*\]\s*$/.test(fm[hi])) fm[hi] = "modified_history:";
    let at = hi + 1;
    while (at < fm.length && /^\s*- /.test(fm[at])) at += 1;
    fm.splice(at, 0, entry);
  }
}

/**
 * 決定済みの判断ノートを open へ戻す(確認箱の「戻す」)。**回答原文の行は消さない**。
 * state を open にし、`answered_at`/`rejected_at`/`route` は外して `reopened_at` を足す
 * (answered_at が残ると、回答の子スレ伝達が「答えが入った」と読み続けるため)。履歴と回答原文へ1行ずつ追記する。
 * 戻す前の選択(`prev`)と、ノートの frontmatter の threads(知らせる先)を返す。
 */
export function reopenVaultDecision(
  key: string,
  now: Date = new Date(),
  env: NodeJS.ProcessEnv = process.env,
): { file: string; prev: string; threadId: string | null; threads: string[] } {
  if (!key.startsWith(VAULT_KEY_PREFIX)) throw new Error("Vault の判断ノートではありません");
  const { id, dir, file } = resolveReopenTarget(key, env);
  const text = fs.readFileSync(file, "utf8");
  const parsed = splitFrontmatter(text);
  if (!parsed || parsed.front.id !== id) throw new Error("判断ノートの frontmatter を読めません");
  const state = parsed.front.state.toLowerCase();
  if (state !== "answered" && !(state === "superseded" && parsed.front.rejected_at)) {
    throw new Error(`この判断はすでに ${parsed.front.state} で、戻す対象ではありません`);
  }
  const { date, iso } = stamp(now);
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const end = lines.indexOf("---", 1);
  if (lines[0] !== "---" || end < 0) throw new Error("frontmatter の終端がありません");
  const fm = lines.slice(1, end).filter((l) => !/^(answered_at|rejected_at|route):/.test(l));
  const setKey = (k: string, v: string) => {
    const i = fm.findIndex((l) => l.startsWith(`${k}:`));
    if (i >= 0) fm[i] = `${k}: ${v}`;
    else fm.push(`${k}: ${v}`);
  };
  setKey("state", "open");
  setKey("reopened_at", iso);
  appendReopenHistory(fm, date);
  const rest = lines.slice(end + 1);
  const hIdx = rest.findIndex((l) => /^##\s+回答原文/.test(l));
  const undoLine = `- 「${date} (確認箱): 決定を戻しました(未回答に戻る。上の回答の行は記録として残す)」`;
  if (hIdx < 0) rest.push("", "## 回答原文と日時", undoLine, "");
  else {
    let j = hIdx + 1;
    while (j < rest.length && !/^##\s/.test(rest[j])) j += 1;
    rest.splice(j, 0, undoLine);
  }
  const prev = rest.slice(Math.max(hIdx, 0)).findLast((l) => /^-\s*「.*(選択|却下)/.test(l)) ?? "";
  const out = ["---", ...fm, "---", ...rest].join("\n");
  const tmp = path.join(dir, `.${id}.md.tmp-${process.pid}`);
  fs.writeFileSync(tmp, out, { mode: 0o644 });
  try {
    const cur = fs.readFileSync(file, "utf8");
    if (cur !== text) throw new Error("書き込み中にノートが変更されました。もう一度試してください");
    fs.renameSync(tmp, file);
  } catch (error) {
    fs.rmSync(tmp, { force: true });
    throw error;
  }
  return { file, prev, threadId: parseThreadId(text), threads: parseThreads(text) };
}

/**
 * 箱側の行(「UIの最終チェック」行・画像つきの行)への回答で、同じ判断を claim している(legacy_keys)ノートも
 * answered にする。これらの行はノートに置き換えず箱側のまま答えるので、これが無いとノートが open のまま残る。
 * ノートが無い(claim していない)ときは null。`keepBoxRow` は呼び出し側が `keepsBoxRow(行)` で判定する。
 */
export function answerClaimingNote(
  boxKey: string,
  keepBoxRow: boolean,
  chosenId: string | null,
  chosenLabel: string | null,
  reason: string,
  now: Date = new Date(),
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  if (!keepBoxRow || boxKey.startsWith(VAULT_KEY_PREFIX)) return null;
  const noteKey = readVaultDecisions(env).claimedBy[boxKey];
  if (!noteKey) return null;
  return answerVaultDecision({ key: noteKey, chosenId, chosenLabel, reason }, now, env);
}

// ---------------------------------------------------------------- 通知の束ね

/**
 * 同一 source・同一内容(subject+summary)の**未読**通知を1行に束ねる(代表=最新)。
 * 既読は束ねない(画面に出さない)。判断・permit・完了まとめなど通知でない項目は触らない。
 */
export function bundleNotifications(
  items: readonly ConfirmBoxItem[],
  isNotification: (item: ConfirmBoxItem) => boolean,
): ConfirmBoxItem[] {
  const groups = new Map<string, ConfirmBoxItem[]>();
  for (const item of items) {
    if (!isNotification(item) || item.state !== "new") continue;
    const k = `${item.source}\u0000${item.subject}\u0000${item.summary}`;
    const g = groups.get(k);
    if (g) g.push(item);
    else groups.set(k, [item]);
  }
  const drop = new Set<string>();
  const rep = new Map<string, ConfirmBoxItem>();
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    const sorted = [...g].sort((a, b) => b.ts - a.ts);
    rep.set(sorted[0].id, {
      ...sorted[0],
      dupCount: g.length,
      memberIds: g.map((i) => i.id),
    });
    for (const i of sorted.slice(1)) drop.add(i.id);
  }
  return items.filter((i) => !drop.has(i.id)).map((i) => rep.get(i.id) ?? i);
}
