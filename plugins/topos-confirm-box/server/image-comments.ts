/**
 * 画像ごとのコメントの保存先。箱ディレクトリの `image_comments.json` 1ファイルに
 * `{ version: 2, items: { <itemId>: { sig, entries: { "<index>": { text, updated_at } } } } }` を置く。
 * sig は画像構成の印(枚数+キャプション等のハッシュ)。印が変わったら古い保存は別の画像のものとして捨てる。
 * 保存は一時ファイルへ書いて置換(読み手が途中の内容を見ない)。壊れたファイルは空として扱い
 * (上書きの前に `.corrupt-<時刻>` へ退避)、次の保存で作り直す(画面を止めない)。read_positions.json と同じ流儀。
 */
import fs from "node:fs";
import path from "node:path";
import type { ImageComment } from "../shared/image-comments.js";

export const IMAGE_COMMENTS_FILE = "image_comments.json";
/** 1件の本文の上限(入力欄の maxLength と同じ)。 */
export const IMAGE_COMMENT_MAX = 2000;
/** itemId の長さ上限。 */
export const ITEM_ID_MAX = 200;

interface Entry {
  text: string;
  updated_at: number;
}
type Entries = Record<string, Entry>;
interface Bucket {
  sig: string;
  entries: Entries;
}
/** 原型を持たない辞書(`__proto__` などの名前を鍵にされても汚れない)。 */
type Store = Record<string, Bucket>;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function parseEntries(raw: unknown): Entries {
  const out: Entries = Object.create(null);
  if (!isRecord(raw)) return out;
  for (const [k, v] of Object.entries(raw)) {
    if (isRecord(v) && typeof v.text === "string" && /^\d+$/.test(k)) {
      out[k] = { text: v.text, updated_at: typeof v.updated_at === "number" ? v.updated_at : 0 };
    }
  }
  return out;
}

/** 読めなかった(壊れた)ファイルを上書きの前に退避する。退避できなくても処理は続ける。 */
function quarantine(file: string): void {
  try {
    fs.renameSync(file, `${file}.corrupt-${Date.now()}`);
  } catch {
    // 退避に失敗しても画面を止めない
  }
}

function readStore(dir: string): Store {
  const file = path.join(dir, IMAGE_COMMENTS_FILE);
  const store: Store = Object.create(null);
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return store; // 無い=空
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    quarantine(file);
    return store;
  }
  if (!isRecord(raw) || !isRecord(raw.items)) {
    quarantine(file);
    return store;
  }
  for (const [id, b] of Object.entries(raw.items)) {
    // 旧形式(印なし)は { "<index>": {...} } がそのまま入っている。
    const modern = isRecord(b) && isRecord(b.entries);
    const entries = parseEntries(modern ? b.entries : b);
    const sig = modern && typeof b.sig === "string" ? b.sig : "";
    if (Object.keys(entries).length > 0) store[id] = { sig, entries };
  }
  return store;
}

function writeStore(dir: string, items: Store): void {
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, IMAGE_COMMENTS_FILE);
  const tmp = path.join(dir, `.${IMAGE_COMMENTS_FILE}.${process.pid}.${Date.now()}.tmp`);
  try {
    fs.writeFileSync(tmp, `${JSON.stringify({ version: 2, items }, null, 2)}\n`, "utf8");
    fs.renameSync(tmp, target);
  } catch (error) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // 後始末の失敗で元のエラーを隠さない
    }
    throw error;
  }
}

function toList(entries: Entries | undefined): ImageComment[] {
  return Object.entries(entries ?? {})
    .map(([k, v]) => ({ index: Number(k), text: v.text }))
    .sort((a, b) => a.index - b.index);
}

function requireId(itemId: string): string {
  const id = itemId.trim();
  if (!id) throw new Error("itemId が空です");
  if (id.length > ITEM_ID_MAX) throw new Error("itemId が長すぎます");
  return id;
}

/** 印が合う保存だけを返す(印が無い呼び出し・旧形式の保存は合うものとして扱う)。 */
function matching(bucket: Bucket | undefined, sig: string | undefined): Entries | undefined {
  if (!bucket) return undefined;
  if (sig !== undefined && bucket.sig !== "" && bucket.sig !== sig) return undefined;
  return bucket.entries;
}

/** そのカードの保存済みコメント(画像の並び順)。画像構成の印が変わっていれば空。 */
export function listImageComments(dir: string, itemId: string, sig?: string): ImageComment[] {
  return toList(matching(readStore(dir)[requireId(itemId)], sig));
}

export interface SetOptions {
  /** そのカードの画像枚数。渡されたら index がこの範囲内かを確かめる。 */
  count?: number;
  /** 画像構成の印。保存済みの印と違うなら古い保存を捨ててから書く。 */
  sig?: string;
  now?: number;
}

/** 1枚分を保存する。本文が空なら消す。保存後の全件を返す。 */
export function setImageComment(
  dir: string,
  itemId: string,
  index: number,
  text: string,
  opts: SetOptions = {},
): ImageComment[] {
  const id = requireId(itemId);
  if (!Number.isInteger(index) || index < 0) throw new Error("index が不正です");
  if (opts.count !== undefined && index >= opts.count) {
    throw new Error("index が画像の枚数を超えています");
  }
  const store = readStore(dir);
  const old = store[id];
  const stale =
    old !== undefined && opts.sig !== undefined && old.sig !== "" && old.sig !== opts.sig;
  const entries: Entries = Object.assign(Object.create(null), stale ? {} : old?.entries);
  const body = text.trim().slice(0, IMAGE_COMMENT_MAX);
  if (body === "") delete entries[String(index)];
  else entries[String(index)] = { text: body, updated_at: opts.now ?? Date.now() };
  if (Object.keys(entries).length === 0) delete store[id];
  else store[id] = { sig: opts.sig ?? (stale ? "" : (old?.sig ?? "")), entries };
  writeStore(dir, store);
  return toList(store[id]?.entries);
}

/** 送れた分(index と本文が今も同じもの)だけ消す。消した後の全件を返す。 */
export function clearSentImageComments(
  dir: string,
  itemId: string,
  sent: readonly ImageComment[],
  sig?: string,
): ImageComment[] {
  const id = requireId(itemId);
  const store = readStore(dir);
  const bucket = store[id];
  const base = matching(bucket, sig);
  if (!bucket || !base) return [];
  const entries: Entries = Object.assign(Object.create(null), base);
  for (const s of sent) {
    if (entries[String(s.index)]?.text === s.text.trim()) delete entries[String(s.index)];
  }
  if (Object.keys(entries).length === 0) delete store[id];
  else store[id] = { sig: bucket.sig, entries };
  writeStore(dir, store);
  return toList(store[id]?.entries);
}

/** カードが完了/閉じたとき、そのカードの保存を丸ごと消す。 */
export function dropImageComments(dir: string, itemId: string, sig?: string): void {
  const id = requireId(itemId);
  const store = readStore(dir);
  // 画像構成の印が違う保存(完了直後に別端末で組み直された分)は残す。
  if (!store[id] || !matching(store[id], sig)) return;
  delete store[id];
  writeStore(dir, store);
}
