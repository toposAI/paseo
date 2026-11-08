/**
 * 画像ごとのコメントの保存先。箱ディレクトリの `image_comments.json` 1ファイルに
 * `{ version, items: { <itemId>: { "<index>": { text, updated_at } } } }` を置く。
 * 保存は一時ファイルへ書いて置換(読み手が途中の内容を見ない)。壊れたファイルは空として扱い、
 * 次の保存で作り直す(画面を止めない)。read_positions.json と同じ流儀。
 */
import fs from "node:fs";
import path from "node:path";
import type { ImageComment } from "../shared/image-comments.js";

export const IMAGE_COMMENTS_FILE = "image_comments.json";
/** 1件の本文の上限(入力欄の maxLength と同じ)。 */
export const IMAGE_COMMENT_MAX = 2000;

interface Entry {
  text: string;
  updated_at: number;
}
type Store = Record<string, Record<string, Entry>>;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function parseEntries(raw: unknown): Record<string, Entry> {
  const out: Record<string, Entry> = {};
  if (!isRecord(raw)) return out;
  for (const [k, v] of Object.entries(raw)) {
    if (isRecord(v) && typeof v.text === "string" && /^\d+$/.test(k)) {
      out[k] = { text: v.text, updated_at: typeof v.updated_at === "number" ? v.updated_at : 0 };
    }
  }
  return out;
}

function readStore(dir: string): Store {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(path.join(dir, IMAGE_COMMENTS_FILE), "utf8"));
  } catch {
    return {};
  }
  if (!isRecord(raw) || !isRecord(raw.items)) return {};
  const store: Store = {};
  for (const [id, entries] of Object.entries(raw.items)) {
    const parsed = parseEntries(entries);
    if (Object.keys(parsed).length > 0) store[id] = parsed;
  }
  return store;
}

function writeStore(dir: string, items: Store): void {
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, IMAGE_COMMENTS_FILE);
  const tmp = path.join(dir, `.${IMAGE_COMMENTS_FILE}.${process.pid}.${Date.now()}.tmp`);
  try {
    fs.writeFileSync(tmp, `${JSON.stringify({ version: 1, items }, null, 2)}\n`, "utf8");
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

function toList(entries: Record<string, Entry> | undefined): ImageComment[] {
  return Object.entries(entries ?? {})
    .map(([k, v]) => ({ index: Number(k), text: v.text }))
    .sort((a, b) => a.index - b.index);
}

function requireId(itemId: string): string {
  const id = itemId.trim();
  if (!id) throw new Error("itemId が空です");
  return id;
}

/** そのカードの保存済みコメント(画像の並び順)。 */
export function listImageComments(dir: string, itemId: string): ImageComment[] {
  return toList(readStore(dir)[itemId]);
}

/** 1枚分を保存する。本文が空なら消す。保存後の全件を返す。 */
export function setImageComment(
  dir: string,
  itemId: string,
  index: number,
  text: string,
  now: number = Date.now(),
): ImageComment[] {
  const id = requireId(itemId);
  if (!Number.isInteger(index) || index < 0) throw new Error("index が不正です");
  const store = readStore(dir);
  const entries = { ...store[id] };
  const body = text.trim().slice(0, IMAGE_COMMENT_MAX);
  if (body === "") delete entries[String(index)];
  else entries[String(index)] = { text: body, updated_at: now };
  if (Object.keys(entries).length === 0) delete store[id];
  else store[id] = entries;
  writeStore(dir, store);
  return toList(store[id]);
}

/** 送れた分(index と本文が今も同じもの)だけ消す。消した後の全件を返す。 */
export function clearSentImageComments(
  dir: string,
  itemId: string,
  sent: readonly ImageComment[],
): ImageComment[] {
  const id = requireId(itemId);
  const store = readStore(dir);
  const entries = { ...store[id] };
  for (const s of sent) {
    if (entries[String(s.index)]?.text === s.text.trim()) delete entries[String(s.index)];
  }
  if (Object.keys(entries).length === 0) delete store[id];
  else store[id] = entries;
  writeStore(dir, store);
  return toList(store[id]);
}
