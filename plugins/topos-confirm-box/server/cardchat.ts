/**
 * カード単位のチャット(確認箱の自由記述欄)。2026-10-22に箱のイベント列へ移行。
 *
 * 以前は `card_chat_requests.jsonl` / `card_chat_replies.jsonl` の2ファイルだったが、
 * **書き手も読み手も居ない**(質問は書けるが返事を書くプロセスが無かった)ため、
 * 箱の正本 `events-YYYYMM.jsonl` に一本化した。PaseoコアのPWAが既に書いている
 * `{"t":"chat",…}` と同じ形なので、**同じ箱に質問と返事が1本の列として残る**。
 *
 * 表示するUIは2つあり、どちらも同じイベント列を読む: このプラグインのカードチャットペインと、
 * コアPWAの確認箱ページ(`packages/server/src/server/confirm-box/page.ts`)。
 * コア側も `applyLine` が `t:"reply"` を折り畳む(e3c435bc9 で対応。それ以前は
 * **PWAから聞くと返事が見えなかった**=旧コメントの残差は解消済み)。
 *
 * - 質問: `{t:"chat", id, key, ts, question, client_message_id}`
 * - 受け箱へ溜めた印: `{t:"chat_queued", id, key, ts, re}`(`re` = 質問の client_message_id。
 *   溜めに**成功した後**にだけ追記する。質問行には立てない=失敗して直接送った質問を催促の対象から外さない)
 * - 返事: `{t:"reply", id, key, ts, re, by, text}`(`re` = 質問の client_message_id)
 *   `by` = ack(受領) | origin_thread(元スレ) | hub_thread(上位スレのsay) | worker(応答ワーカー) | fallback(詰み)
 *
 * 通常の質問(`sayToCard`)でUIが書くのは質問と**即時の受領(ack)**だけ。ペイン発(`askFromPane`)は
 * ackを書かず、上位スレの `say` だけが返事になる(方式a)。本回答は `confirm_box_reply_worker.py`
 * (60秒ごと)が元スレへの転送かLLMで書き戻す=**このプラグインUIから聞いた限りは**
 * 受領が同期で必ず1行返る(fail-open)。
 * 未知の `t` は既存の読み手が無視する契約なので、この2行を足しても箱は壊れない。
 */
import fs from "node:fs";
import path from "node:path";
import { isImageComment } from "../shared/card-pane.js";
import { enqueueFromPane } from "./card-direct.js";
import { readGeneralCoordinatorId } from "./coordinator-threads.js";

const EVENTS_FILE = /^events-\d{6}\.jsonl$/;
/** 旧形式(読み取りのみ・互換のため残す。新規の書き込みはしない)。 */
export const LEGACY_REQUESTS_FILE = "card_chat_requests.jsonl";
export const LEGACY_REPLIES_FILE = "card_chat_replies.jsonl";

const TEXT_MAX = 600;
const ID_MAX = 200;
const MESSAGES_SHOWN = 40;
// 受領の文言は中立にする。元スレが無い項目(保留中・手動投函)でも同じ文言が出るため、
// 「担当スレに確認します」と言い切ると実態とずれる(2026-10-22レビュー)。
export const ACK_TEXT = "受け取りました。返事を作ります(出たらここに表示されます)";

export interface CardChatMessage {
  ts: number;
  role: "user" | "reply";
  by: string;
  text: string;
}

/** どの項目への質問か。箱の項目は `key` を持たないことがあるので `id` は必須。 */
export interface CardChatTarget {
  id: string;
  key?: string | null;
}

/** 複数行を**1回のwrite**で書く(間に読み手が割り込むと、片方だけ見えて二重ackになる)。 */
function appendLines(dir: string, file: string, objs: readonly unknown[]): void {
  if (objs.length === 0) return;
  fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(path.join(dir, file), objs.map((o) => `${JSON.stringify(o)}\n`).join(""), {
    encoding: "utf-8",
    mode: 0o600,
  });
}

function eventFiles(dir: string): string[] {
  try {
    return fs
      .readdirSync(dir)
      .filter((name) => EVENTS_FILE.test(name))
      .sort();
  } catch {
    return [];
  }
}

function readRows(dir: string, file: string): Record<string, unknown>[] {
  let text = "";
  try {
    text = fs.readFileSync(path.join(dir, file), "utf-8");
  } catch {
    return [];
  }
  const out: Record<string, unknown>[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as Record<string, unknown>);
    } catch {
      // 壊れた行は読み飛ばす
    }
  }
  return out;
}

/**
 * イベント列の読み取りキャッシュ(ファイル名・大きさ・mtime が同じなら前回の行を使い回す)。
 *
 * `boxRows` は確認箱の一覧・件数・ack のたびに全イベントファイルを読み直していた(実測 145ms/回)。
 * 追記は必ず大きさを変えるので、追記を見落とすことはない。返す配列は呼び手が書き換えない前提
 * (現在の呼び出しは読み取りだけ)。mtime が同じで大きさも同じ追記は原理的に起きない(1行が必ず増える)。
 */
const boxRowsCache: { dir: string; key: string; rows: Record<string, unknown>[] } = {
  dir: "",
  key: "",
  rows: [],
};

/** テスト・退避用。次の `boxRows` で必ず読み直す。 */
export function resetBoxRowsCache(): void {
  boxRowsCache.dir = "";
  boxRowsCache.key = "";
  boxRowsCache.rows = [];
}

function rowsCacheKey(dir: string, names: string[]): string {
  const parts: string[] = [];
  for (const name of names) {
    try {
      const st = fs.statSync(path.join(dir, name));
      parts.push(`${name}:${st.size}:${st.mtimeMs}`);
    } catch {
      parts.push(`${name}:?`); // 消えた・読めない → 鍵を変えて読み直させる
    }
  }
  return parts.join("|");
}

export function boxRows(dir: string): Record<string, unknown>[] {
  const names = eventFiles(dir);
  const key = rowsCacheKey(dir, names);
  if (boxRowsCache.dir === dir && boxRowsCache.key === key) return boxRowsCache.rows;
  const rows: Record<string, unknown>[] = [];
  for (const name of names) rows.push(...readRows(dir, name));
  boxRowsCache.dir = dir;
  boxRowsCache.key = key;
  boxRowsCache.rows = rows;
  return rows;
}

function chatsFile(): string {
  const now = new Date();
  const ym = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}`;
  return `events-${ym}.jsonl`;
}

function targetKeys(target: CardChatTarget): string[] {
  return [target.id, target.key ?? ""].map((v) => v.trim()).filter((v) => v.length > 0);
}

function field(row: Record<string, unknown>, name: string): string {
  const value = row[name];
  return typeof value === "string" ? value : "";
}

/** その項目の行か(id か key の一致)。 */
function cardMatcher(keys: string[]): (row: Record<string, unknown>) => boolean {
  return (row) => {
    const key = field(row, "key");
    return keys.includes(field(row, "id")) || (key.length > 0 && keys.includes(key));
  };
}

/** 出し直す旨の返信とみなす語(投函元・総司令塔が「新しいカードで出し直します」と返した形)。 */
const REDO_REPLY =
  /出し直|出しなおし|作り直|作りなおし|やり直|新しいカード|再投函|修正版|直して(から|出)/;

/**
 * そのカードにユーザーのコメント(`chat`)、または投函元の「出し直す」旨の返信が付いているか。
 * 付いたあとに選択肢を選ばず「完了」で閉じた回を、承認と取り違えないための判定(2026-11-24 ui-7586241cb2)。
 * 受領(`by: "ack"`)は機械の定型文なので数えない。
 */
export function cardHasCommentOrRedoReply(dir: string, target: CardChatTarget): boolean {
  const mine = cardMatcher(targetKeys(target));
  return boxRows(dir).some((row) => {
    if (!mine(row)) return false;
    if (row.t === "chat") return field(row, "question").trim().length > 0;
    if (row.t === "reply") return field(row, "by") !== "ack" && REDO_REPLY.test(field(row, "text"));
    return false;
  });
}

export function sayToCard(
  dir: string,
  target: CardChatTarget,
  text: string,
): { ok: boolean; message: string; hidden?: boolean; replacedBy?: string | null } {
  const id = (target.id ?? "").trim().slice(0, ID_MAX);
  const key = (target.key ?? "").trim().slice(0, ID_MAX) || null;
  const clean = text.replace(/\s+/g, " ").trim().slice(0, TEXT_MAX);
  if (!id) return { ok: false, message: "この項目はチャットできません(id なし)" };
  if (!clean) return { ok: false, message: "空です" };
  // 取り下げたカードへは書かない(`askFromPane` と同じ理由。2026-11-22)。
  const replacement = hiddenReplacement(dir, { id, key: key ?? undefined });
  if (replacement !== undefined) {
    return {
      ok: false,
      message: hiddenRefusal(replacement),
      hidden: true,
      replacedBy: replacement,
    };
  }

  const ts = Date.now();
  // 同じ項目に何度でも聞けるので、ms まで入れて一意にする(再起動をまたいでも衝突しない)。
  const clientMessageId = `cbui-${id}-${ts}`.slice(0, ID_MAX * 2);
  // 質問と受領は**同じwrite**で書く。2回に分けると、その隙にワーカーが読んで
  // 受領を二重に書くことがある(2026-10-22レビュー)。
  // fail-open: 本回答が来なくても「受け取った」は必ず1行返る(ユーザーに無反応を作らない)。
  appendLines(dir, chatsFile(), [
    {
      t: "chat",
      id,
      key,
      ts,
      question: clean,
      client_message_id: clientMessageId,
      source: "plugin",
    },
    {
      t: "reply",
      id,
      key,
      ts,
      re: clientMessageId,
      by: "ack",
      text: ACK_TEXT,
    },
  ]);
  return { ok: true, message: "送りました" };
}

/** ペイン発の質問の本文上限(ペインの入力欄の上限に合わせる。改行は残す)。 */
const PANE_TEXT_MAX = 4000;
/** これより古いペイン発の質問は待ち表示・集計から外す。Python `QUESTION_MAX_AGE_S`(7日)と同じ。 */
const PANE_MAX_AGE_MS = 7 * 24 * 3600 * 1000;
/** 返信IDの全長上限。Python側が `re` を200字で切るので、ここで200字以内に収める。 */
const REPLY_ID_MAX = 200;
/** 返信待ちを「sayなし」とみなす秒数。Python `confirm_box_reply.SAY_WAIT_S` と同じ。 */
export const SAY_WAIT_MS = 180_000;

/**
 * ペインからの質問を台帳へ書く(方式a)。ackは書かない=返事は上位スレのsayだけ。
 * `target` = 送り先スレ(催促ワーカーの宛先)。返信ID(`replyId`)を返す。
 * `queued` = 受け箱(通知まとめ)へ溜めた質問。宛先へはダイジェストで届くので、`queued:true` を
 * 行に残して Python 側の3分催促・詫びの対象から外す(2026-11-08。行は残すので画面の
 * 「返事待ち」と say/decide は従来どおり効く)。
 */
export function askFromPane(
  dir: string,
  target: CardChatTarget,
  text: string,
  agentId: string,
  now: number = Date.now(),
  queued = false,
): {
  ok: boolean;
  message: string;
  replyId?: string;
  hidden?: boolean;
  replacedBy?: string | null;
} {
  const id = (target.id ?? "").trim().slice(0, ID_MAX);
  const key = (target.key ?? "").trim().slice(0, ID_MAX) || null;
  const clean = text.trim().slice(0, PANE_TEXT_MAX);
  if (!id) return { ok: false, message: "この項目はチャットできません(id なし)" };
  if (!clean) return { ok: false, message: "空です" };
  if (!agentId.trim()) return { ok: false, message: "送り先がありません" };
  // 取り下げたカードへは書かない(2026-11-22 ユーザー「隠したカードのチャット欄が残る」)。
  // その質問は誰も読まない=迷子になるので、代わりのカードを伝えて送らせない。
  // 代わりが無い時は呼び手(サーバー)が総司令塔の受け箱へ回すため、`hidden`/`replacedBy` を返す。
  const replacement = hiddenReplacement(dir, { id, key: key ?? undefined });
  if (replacement !== undefined) {
    return {
      ok: false,
      message: hiddenRefusal(replacement),
      hidden: true,
      replacedBy: replacement,
    };
  }
  const replyId = `cbui-${id.slice(0, 120)}-${now}`.slice(0, REPLY_ID_MAX);
  appendLines(dir, chatsFile(), [
    {
      t: "chat",
      id,
      key,
      ts: now,
      question: clean,
      client_message_id: replyId,
      source: "pane",
      target: agentId.trim(),
      ...(queued ? { queued: true } : {}),
    },
  ]);
  return { ok: true, message: "記録しました", replyId };
}

/**
 * ペイン発の質問を**受け箱(通知まとめ)へ溜められた後**に、その事実を台帳へ追記する。
 *
 * 質問行(`askFromPane`)の時点で `queued` を立ててはいけない: 溜めに失敗して直接送信へ倒れた
 * 質問まで Python 側の催促(`nudge_due`)・詫び(`give_up_pane_questions`)の対象から外れ、
 * **催促も詫びも出ない質問**ができる(2026-11-08 出口レビュー指摘1)。溜まった時にだけ呼ぶ。
 * 追記順は箱の1本の列のまま(行は消さない)。読む側(Python `confirm_box_reply.pane_status`)が
 * `re` ごとに折り畳んで `queued` として扱う(`t:"chat_queued"` は未知の `t` として他の読み手は無視する)。
 */
export function markQueuedFromPane(
  dir: string,
  target: CardChatTarget,
  replyId: string,
  now: number = Date.now(),
): boolean {
  const id = (target.id ?? "").trim().slice(0, ID_MAX);
  const re = (replyId ?? "").trim().slice(0, REPLY_ID_MAX);
  if (!id || !re.startsWith("cbui-")) return false;
  appendLines(dir, chatsFile(), [
    {
      t: "chat_queued",
      id,
      key: (target.key ?? "").trim().slice(0, ID_MAX) || null,
      ts: now,
      re,
    },
  ]);
  return true;
}

/** 送信(上位スレへの転送)に失敗したペイン発の質問を取り消す。催促・待ち表示・集計から外れる。 */
export function cancelFromPane(dir: string, target: CardChatTarget, replyId: string): boolean {
  const id = (target.id ?? "").trim().slice(0, ID_MAX);
  const re = replyId.trim().slice(0, REPLY_ID_MAX);
  if (!id || !re.startsWith("cbui-")) return false;
  appendLines(dir, chatsFile(), [
    {
      t: "chat_cancel",
      id,
      key: (target.key ?? "").trim().slice(0, ID_MAX) || null,
      ts: Date.now(),
      re,
    },
  ]);
  return true;
}

export interface PanePending {
  re: string;
  ts: number;
  state: "waiting" | "overdue";
  nudges: number;
}

/** 台帳から「say済み(ack以外の返事)」「取消済み」の返信IDと、返信IDごとの催促回数を集める。 */
function paneLedgerState(rows: Record<string, unknown>[]) {
  const answered = new Set<string>();
  const cancelled = new Set<string>();
  const nudges = new Map<string, number>();
  for (const r of rows) {
    const re = field(r, "re");
    if (r.t === "reply" && field(r, "by") !== "ack") answered.add(re);
    else if (r.t === "chat_cancel") cancelled.add(re);
    else if (r.t === "nudge") nudges.set(re, (nudges.get(re) ?? 0) + 1);
  }
  return { answered, cancelled, nudges };
}

/** ペイン発で、まだsay(ack以外の返事)が無い質問。Python `pane_status` の写し(7日超・取消済みは除く)。 */
export function panePending(
  dir: string,
  target: CardChatTarget,
  now: number = Date.now(),
  preRead?: Record<string, unknown>[],
): PanePending[] {
  const rows = preRead ?? boxRows(dir);
  const mine = cardMatcher(targetKeys(target));
  const { answered, cancelled, nudges } = paneLedgerState(rows);
  const out: PanePending[] = [];
  for (const r of rows) {
    if (r.t !== "chat" || r.source !== "pane" || !mine(r) || typeof r.ts !== "number") continue;
    // 画像への直接コメントは返事を求めない(2026-11-06 ユーザー指示)。催促・返事待ちの対象外。
    if (isImageComment(field(r, "question"))) continue;
    const re = field(r, "client_message_id");
    if (!re || answered.has(re) || cancelled.has(re) || r.ts < now - PANE_MAX_AGE_MS) continue;
    out.push({
      re,
      ts: r.ts,
      state: now - r.ts >= SAY_WAIT_MS ? "overdue" : "waiting",
      nudges: nudges.get(re) ?? 0,
    });
  }
  return out;
}

/**
 * 画面で見た印(`t:"seen"`)。未読の返事を消すためだけに使う(未知の t は他の読み手が無視する)。
 * **既に読んでいる(最後の返事より新しい seen がある)ときは書かない**: 開く・選ぶ・跳ぶたびに
 * 1行増えると台帳が無制限に伸びるため(2026-11-05 出口レビュー指摘1)。
 */
export function markSeen(dir: string, target: CardChatTarget, now: number = Date.now()): boolean {
  const id = (target.id ?? "").trim().slice(0, ID_MAX);
  if (!id) return false;
  const rows = boxRows(dir);
  const mine = cardMatcher(targetKeys(target));
  const { lastReplyAt } = replyStats(rows, mine, now);
  if (lastReplyAt === null || lastSeenAt(rows, mine) >= lastReplyAt) return false;
  appendLines(dir, chatsFile(), [
    { t: "seen", id, key: (target.key ?? "").trim().slice(0, ID_MAX) || null, ts: now },
  ]);
  return true;
}

export interface CardChatMarks {
  /** 送ったが、まだ ack 以外の返事が無い質問がある(＝返事待ち)。 */
  waiting: boolean;
  /** 返事が届いていて、まだ画面で見ていない(＝未読)。 */
  unread: boolean;
  /** 届いた返事の数(受領 ack は数えない)。 */
  replies: number;
  /** いちばん新しい返事の時刻(無ければ null)。 */
  lastReplyAt: number | null;
}

/**
 * 一覧に出す印(返事待ち・未読)を**台帳から**作る。画面のメモリではなく毎回ここから作るので、
 * 再読み込み・絞り込み切替でも消えない(2026-11-05 ユーザー決定)。
 * 7日より古い質問・返事は数えない(Python `QUESTION_MAX_AGE_S` と同じ)。
 */
export function cardChatMarks(
  dir: string,
  target: CardChatTarget,
  now: number = Date.now(),
  preRead?: Record<string, unknown>[],
): CardChatMarks {
  const rows = preRead ?? boxRows(dir);
  const mine = cardMatcher(targetKeys(target));
  const waiting = panePending(dir, target, now, rows).length > 0;
  const { replies, lastReplyAt } = replyStats(rows, mine, now);
  const seenAt = lastSeenAt(rows, mine);
  // 返事待ちが残っている間は「届いた」とは言わない(まだ次の返事を待っている)。
  const unread = !waiting && lastReplyAt !== null && lastReplyAt > seenAt;
  return { waiting, unread, replies, lastReplyAt };
}

/**
 * そのカードが「ユーザーの送信後、まだ返事が来ていない」状態か。サイドバーのバッジの数から外す判定
 * (2026-11-08 ユーザー「カードのチャット欄で送信したら一度バッジを消して、返信来たらまた出して」)。
 * いちばん新しい質問(取消済み・画像への直接コメント・7日超は除く)が、いちばん新しい返事
 * (受領 ack は返事に数えない)より新しければ返事待ち。返事が来れば自然に false へ戻る。
 */
export function isAwaitingReply(
  rows: Record<string, unknown>[],
  mine: (row: Record<string, unknown>) => boolean,
  now: number,
): boolean {
  const cancelled = new Set<string>();
  for (const r of rows) if (r.t === "chat_cancel") cancelled.add(field(r, "re"));
  let lastAsk = 0;
  for (const r of rows) {
    if (r.t !== "chat" || typeof r.ts !== "number" || !mine(r)) continue;
    if (r.ts < now - PANE_MAX_AGE_MS || isImageComment(field(r, "question"))) continue;
    if (cancelled.has(field(r, "client_message_id"))) continue;
    lastAsk = Math.max(lastAsk, r.ts);
  }
  if (lastAsk === 0) return false;
  const { lastReplyAt } = replyStats(rows, mine, now);
  return lastReplyAt === null || lastReplyAt < lastAsk;
}

/**
 * onlyIds 照合の候補。Python の answerable_ids は素の `j-…`、vault 項目の TS 側は
 * id=`pending:vault:j-…` / key=`vault:j-…` なので、素の値・`pending:` 除去・`vault:` 除去・両方除去を試す。
 */
function onlyIdCandidates(value: string | null | undefined): string[] {
  if (!value) return [];
  const noPending = value.replace(/^pending:/, "");
  const noVault = value.replace(/^vault:/, "");
  const noBoth = noPending.replace(/^vault:/, "");
  return [value, noPending, noVault, noBoth];
}

/**
 * 返事待ちのカードを数える。`onlyIds` を渡すと、その id(Python badge-count の answerable_ids =
 * バッジの total に入る件)に当たる件だけを数える。total に入らない件の返事待ちを total から引くと
 * バッジが実際のカード数より小さく(負にも)なるため(2026-11-12)。null なら全件を数える(確認箱タブ側)。
 */
export function countAwaitingReply(
  items: { id: string; key?: string | null }[],
  rows: Record<string, unknown>[],
  now: number,
  onlyIds: ReadonlySet<string> | null = null,
): number {
  // 台帳を項目ごとに走査すると項目数 × 全行数ぶん積み上がるため、1回走査の印から数える。
  const marks = cardReplyMarksForAll(items, now, rows);
  let n = 0;
  for (const item of items) {
    if (
      onlyIds &&
      ![...onlyIdCandidates(item.id), ...onlyIdCandidates(item.key)].some((c) => onlyIds.has(c))
    ) {
      continue;
    }
    if (marks.get(item.id)?.waiting) n += 1;
  }
  return n;
}

export interface CardReplyMarks {
  /** 送ったが返事がまだ(バッジの数から外す)。 */
  waiting: boolean;
  /** 返事が届いていて、まだ画面で見ていない(カードに目印を出す)。 */
  unread: boolean;
}

/** 通常カード向けの印。台帳から毎回作る(`cardChatMarks` はペイン発だけを見るので別に持つ)。 */
export function cardReplyMarks(
  dir: string,
  target: CardChatTarget,
  now: number = Date.now(),
  preRead?: Record<string, unknown>[],
): CardReplyMarks {
  const rows = preRead ?? boxRows(dir);
  const mine = cardMatcher(targetKeys(target));
  const waiting = isAwaitingReply(rows, mine, now);
  const { lastReplyAt } = replyStats(rows, mine, now);
  return {
    waiting,
    unread: !waiting && lastReplyAt !== null && lastReplyAt > lastSeenAt(rows, mine),
  };
}

/**
 * 全項目ぶんの返事待ち・未読の印を **台帳を1回だけ走査** して作る。
 * 項目ごとに `cardReplyMarks` を呼ぶと、項目数 × 全行数ぶん走査が積み上がり、
 * 項目が増えるたびに一覧の組み立てがイベントループを塞ぐ(実データで計測: 約840項目 ×
 * 約1万行で1秒超)。判定の中身は従来の `isAwaitingReply` / `replyStats` / `lastSeenAt` と
 * 同じ規則だが、走査は1回にまとめる。
 *
 * 規則(従来どおり):
 * - 返事待ち: いちばん新しい質問(取消済み・画像への直接コメント・7日超を除く)が
 *   いちばん新しい返事(受領 ack は除く)より新しい。
 * - 未読: 返事待ちでなく、返事が最後に見た時刻より新しい。
 * - 返事は「この項目宛」か「この項目から出したペイン質問への返事」だけ数える
 *   (`replyStats` の asked 照合と同義。質問側の採否は問いません)。
 */
interface ReplyMarkAcc {
  lastAsk: number;
  lastReplyAt: number | null;
  lastSeenAt: number;
}

function buildTargetByKey(targets: readonly CardChatTarget[]): Map<string, string[]> {
  const byKey = new Map<string, string[]>();
  for (const t of targets) {
    const keys = targetKeys(t);
    if (keys.length === 0) continue;
    for (const k of keys) {
      const list = byKey.get(k);
      if (list) list.push(t.id);
      else byKey.set(k, [t.id]);
    }
  }
  return byKey;
}

function buildAskedOwner(
  rows: Record<string, unknown>[],
  byKey: ReadonlyMap<string, string[]>,
): Map<string, string[]> {
  const askedOwner = new Map<string, string[]>();
  for (const r of rows) {
    if (r.t !== "chat" || r.source !== "pane") continue;
    const re = field(r, "client_message_id");
    if (!re) continue;
    for (const id of ownersOf(r, byKey)) {
      const list = askedOwner.get(re);
      if (list) list.push(id);
      else askedOwner.set(re, [id]);
    }
  }
  return askedOwner;
}

function applyReplyMarkRow(
  r: Record<string, unknown>,
  accs: Map<string, ReplyMarkAcc>,
  byKey: ReadonlyMap<string, string[]>,
  askedOwner: ReadonlyMap<string, string[]>,
  cancelled: ReadonlySet<string>,
  cutoff: number,
): void {
  const accFor = (id: string): ReplyMarkAcc => {
    let a = accs.get(id);
    if (!a) {
      a = { lastAsk: 0, lastReplyAt: null, lastSeenAt: 0 };
      accs.set(id, a);
    }
    return a;
  };
  if (r.t === "chat") {
    if (typeof r.ts !== "number" || r.ts < cutoff) return;
    if (isImageComment(field(r, "question"))) return;
    if (cancelled.has(field(r, "client_message_id"))) return;
    for (const id of ownersOf(r, byKey)) {
      const a = accFor(id);
      if (r.ts > a.lastAsk) a.lastAsk = r.ts;
    }
  } else if (r.t === "reply") {
    if (typeof r.ts !== "number" || field(r, "by") === "ack" || r.ts < cutoff) return;
    const owners = new Set<string>([
      ...ownersOf(r, byKey),
      ...(askedOwner.get(field(r, "re")) ?? []),
    ]);
    for (const id of owners) {
      const a = accFor(id);
      if (a.lastReplyAt === null || r.ts > a.lastReplyAt) a.lastReplyAt = r.ts;
    }
  } else if (r.t === "seen") {
    if (typeof r.ts !== "number") return;
    for (const id of ownersOf(r, byKey)) {
      const a = accFor(id);
      if (r.ts > a.lastSeenAt) a.lastSeenAt = r.ts;
    }
  }
}

export function cardReplyMarksForAll(
  targets: readonly CardChatTarget[],
  now: number,
  preRead?: Record<string, unknown>[],
  dirForRows?: string,
): Map<string, CardReplyMarks> {
  const rows = preRead ?? (dirForRows ? boxRows(dirForRows) : []);
  if (!dirForRows && !preRead) return new Map();
  const cutoff = now - PANE_MAX_AGE_MS;
  const byKey = buildTargetByKey(targets);
  const accs = new Map<string, ReplyMarkAcc>();
  // 取消済みの質問ID(従来の isAwaitingReply と同じく項目を問わず集める)
  const cancelled = new Set<string>();
  for (const r of rows) if (r.t === "chat_cancel") cancelled.add(field(r, "re"));
  // 返事の `re` 照合用に、ペイン質問ID → 項目id の対応を先に作る(台帳全体から1回で作る)。
  // 対象は `askedIds` と同じくペイン発の質問だけに限る(通常カードの質問への返事は数えない)。
  const askedOwner = buildAskedOwner(rows, byKey);
  for (const r of rows) {
    applyReplyMarkRow(r, accs, byKey, askedOwner, cancelled, cutoff);
  }
  const result = new Map<string, CardReplyMarks>();
  for (const [id, a] of accs) {
    const waiting = a.lastAsk > 0 && (a.lastReplyAt === null || a.lastReplyAt < a.lastAsk);
    result.set(id, {
      waiting,
      unread: !waiting && a.lastReplyAt !== null && a.lastReplyAt > a.lastSeenAt,
    });
  }
  return result;
}

function ownersOf(row: Record<string, unknown>, byKey: ReadonlyMap<string, string[]>): string[] {
  const ids: string[] = [];
  const idVal = field(row, "id");
  const keyVal = field(row, "key");
  const a = idVal ? byKey.get(idVal) : undefined;
  if (a) ids.push(...a);
  if (keyVal && keyVal !== idVal) {
    const b = byKey.get(keyVal);
    if (b) ids.push(...b);
  }
  return ids;
}

type RowMatcher = (row: Record<string, unknown>) => boolean;

/** この項目から出したペイン質問のID(返事の `re` 照合用)。 */
function askedIds(rows: Record<string, unknown>[], mine: RowMatcher): Set<string> {
  const asked = new Set<string>();
  for (const r of rows) {
    if (r.t !== "chat" || r.source !== "pane" || !mine(r)) continue;
    const re = field(r, "client_message_id");
    if (re) asked.add(re);
  }
  return asked;
}

/** この項目の画面で最後に見た時刻(無ければ 0)。 */
function lastSeenAt(rows: Record<string, unknown>[], mine: RowMatcher): number {
  let seenAt = 0;
  for (const r of rows) {
    if (r.t !== "seen" || typeof r.ts !== "number" || !mine(r)) continue;
    seenAt = Math.max(seenAt, r.ts);
  }
  return seenAt;
}

/** 届いた返事の数と最新時刻。受領(ack)は返事に数えない。7日超は数えない。 */
function replyStats(
  rows: Record<string, unknown>[],
  mine: RowMatcher,
  now: number,
): { replies: number; lastReplyAt: number | null } {
  const asked = askedIds(rows, mine);
  let replies = 0;
  let lastReplyAt: number | null = null;
  for (const r of rows) {
    if (!isCountableReply(r, now)) continue;
    // 返事は「この項目宛」か「この項目から出した質問への返事」だけ数える。
    if (!mine(r) && !asked.has(field(r, "re"))) continue;
    replies += 1;
    const ts = r.ts as number;
    if (lastReplyAt === null || ts > lastReplyAt) lastReplyAt = ts;
  }
  return { replies, lastReplyAt };
}

function isCountableReply(r: Record<string, unknown>, now: number): boolean {
  if (r.t !== "reply" || typeof r.ts !== "number" || field(r, "by") === "ack") return false;
  return r.ts >= now - PANE_MAX_AGE_MS;
}

/** 箱のイベント列から、その項目の質問と返事。返事は `re`(質問ID)でも照合する。 */
function boxMessages(rows: Record<string, unknown>[], keys: string[]): CardChatMessage[] {
  const mine = cardMatcher(keys);
  const asked = new Set<string>();
  const out: CardChatMessage[] = [];
  for (const r of rows) {
    if (r.t !== "chat" || !mine(r)) continue;
    if (typeof r.ts !== "number" || typeof r.question !== "string") continue;
    out.push({ ts: r.ts, role: "user", by: "user", text: r.question });
    const cid = field(r, "client_message_id");
    if (cid.length > 0) asked.add(cid);
  }
  for (const r of rows) {
    if (r.t !== "reply" || typeof r.ts !== "number" || typeof r.text !== "string") continue;
    if (!mine(r) && !asked.has(field(r, "re"))) continue;
    out.push({ ts: r.ts, role: "reply", by: field(r, "by"), text: r.text });
  }
  return out;
}

/** 旧形式(2026-10-22以前に書かれた行があれば)も表示する。読み取りのみ。 */
function legacyMessages(dir: string, keys: string[]): CardChatMessage[] {
  const mine = cardMatcher(keys);
  const out: CardChatMessage[] = [];
  for (const r of readRows(dir, LEGACY_REQUESTS_FILE)) {
    if (typeof r.ts === "number" && typeof r.text === "string" && mine(r)) {
      out.push({ ts: r.ts, role: "user", by: "user", text: r.text });
    }
  }
  for (const r of readRows(dir, LEGACY_REPLIES_FILE)) {
    if (typeof r.ts === "number" && typeof r.text === "string" && mine(r)) {
      out.push({ ts: r.ts, role: "reply", by: field(r, "by"), text: r.text });
    }
  }
  return out;
}

/**
 * その id/key の項目が箱(item 行)にあるか。URL 手打ち・決定済みで消えた項目の会話を
 * 開いた時に「送っても迷子になる」ことをUIで伝えるために使う(2026-10-22)。
 */
export function cardExists(
  dir: string,
  target: CardChatTarget,
  preRead?: Record<string, unknown>[],
): boolean {
  const rows = preRead ?? boxRows(dir);
  const keys = targetKeys(target);
  if (isHiddenTarget(rows, target)) return false;
  return rows.some((r) => (r.t === "item" || !r.t) && cardMatcher(keys)(r));
}

/**
 * `hide` 済みのカード(まだ `unhide` されていない)の id 集合。後勝ち=追記順で最後の hide/unhide が正。
 * 箱を畳む `foldBoxEvents` が終状態として一覧から外すのと**同じ規則**を、行だけで見るために置く
 * (隠したカードのチャット欄が一覧から消えても読めて残っていた。2026-11-22)。
 */
export function hiddenCardIds(rows: readonly Record<string, unknown>[]): Set<string> {
  const hidden = new Set<string>();
  for (const r of rows) {
    if (r.t === "hide" && typeof r.id === "string" && r.id) hidden.add(r.id);
    else if (r.t === "unhide" && typeof r.id === "string") hidden.delete(r.id);
  }
  return hidden;
}

/**
 * その id/key が取り下げたカードを指しているか。
 *
 * **id を優先する**: 同じ key のまま作り直されたカード(`hide` した旧カードと同じ key の新カード)を
 * 旧カードと一緒に隠れ扱いにしてはいけない(作り直しが送れなくなる)。id で引けない時だけ key で引き、
 * その key に当たる item が**すべて**隠れているときだけ真にする(2026-11-22 出口レビュー指摘2)。
 */
export function isHiddenTarget(
  rows: readonly Record<string, unknown>[],
  target: CardChatTarget,
): boolean {
  const hidden = hiddenCardIds(rows);
  if (hidden.size === 0) return false;
  const items = rows.filter((r) => r.t === "item" || !r.t);
  const id = (target.id ?? "").trim();
  if (id) {
    const byId = items.filter((r) => field(r, "id") === id);
    if (byId.length > 0) return byId.some((r) => hidden.has(field(r, "id")));
  }
  const byKey = items.filter(cardMatcher(targetKeys({ id: "", key: target.key })));
  return byKey.length > 0 && byKey.every((r) => hidden.has(field(r, "id")));
}

/**
 * 取り下げたカードの代わりに作られたカード(同じ key / key の接頭辞 `<旧key>-`)。
 * 無ければ null。`hiddenReplacement` は「取り下げられていない」時だけ undefined を返す。
 */
export function replacementOf(
  rows: readonly Record<string, unknown>[],
  oldId: string,
  oldKey: string | null,
): string | null {
  const hidden = hiddenCardIds(rows);
  const items = rows.filter((r) => (r.t === "item" || !r.t) && !hidden.has(field(r, "id")));
  const byReissue = items.find((r) => field(r, "reissued_from") === oldId);
  if (byReissue) return field(byReissue, "id") || null;
  const key = (oldKey ?? "").trim();
  if (!key) return null;
  // 代わりは**旧カードより後に出たカード**だけ(短い key の旧カードは後から作られた長い key の
  // 下位になっただけ、という拾い違いを防ぐ。2026-11-22 出口レビュー指摘6)。
  const at = rows.findIndex((r) => (r.t === "item" || !r.t) && field(r, "id") === oldId);
  const later = at >= 0 ? rows.slice(at + 1) : rows;
  const candidates = later.filter((r) => (r.t === "item" || !r.t) && !hidden.has(field(r, "id")));
  const same = candidates.filter((r) => field(r, "id") !== oldId && field(r, "key") === key);
  const prefix = candidates.filter((r) => {
    const k = field(r, "key");
    return field(r, "id") !== oldId && k.length > key.length && k.startsWith(`${key}-`);
  });
  const hit = same.at(-1) ?? prefix.at(-1);
  return hit ? field(hit, "id") || null : null;
}

/** 取り下げ済みなら代わり(無ければ null)、取り下げられていなければ undefined。 */
export function hiddenReplacement(
  dir: string,
  target: CardChatTarget,
  preRead?: Record<string, unknown>[],
): string | null | undefined {
  const rows = preRead ?? boxRows(dir);
  if (!isHiddenTarget(rows, target)) return undefined;
  // 画面の URL(`?card=`)は id だけなので、消えたカードでは key が渡ってこない。key の接頭辞で
  // 代わりを引けるよう、台帳の行からそのカード自身の key を補う(2026-11-22)。
  // key だけで指した欄(`?card=` なし)も、隠れていると確定した item の id を主に使う。
  const items = rows.filter((r) => r.t === "item" || !r.t);
  const hidden = hiddenCardIds(rows);
  const own =
    items.find((r) => field(r, "id") === (target.id ?? "").trim()) ??
    items.find((r) => hidden.has(field(r, "id")) && cardMatcher(targetKeys(target))(r));
  const id = own ? field(own, "id") : (target.id ?? "").trim();
  const key = target.key ?? (own ? field(own, "key") || null : null);
  return replacementOf(rows, id, key);
}

/**
 * 代わりのカードが無い時に、取り下げたカードへの発言を回す先(総司令塔スレの agent ID)。
 * 正本は起こしデーモンと同じ `domains/general/coordinator_id`(`readGeneralCoordinatorId`)。
 */
export function coordinatorDestFor(
  read: () => string | null = readGeneralCoordinatorId,
): string | null {
  try {
    return read();
  } catch {
    return null;
  }
}

/**
 * 取り下げたカード(代わりが無い)への発言を、総司令塔の受け箱へ回す本文。
 * どのカードのどの発言かが分かるようにする(受け箱では CardChatPane の吹き出しが無い)。
 */
export function hiddenForwardText(
  target: CardChatTarget,
  id: string,
  subject: string,
  text: string,
): string {
  const title = subject ? `「${subject}」` : "";
  return `[確認箱] 取り下げたカード(${id}${title})のチャット欄に発言が来ました: ${text}`;
}

/** 取り下げたカードへ送ろうとした時の案内。代わりがあればそこへ、無ければ総司令塔へ。 */
export function hiddenRefusal(replacement: string | null): string {
  return replacement
    ? `このカードは取り下げ済みです。代わりのカード(${replacement})のチャット欄から送ってください。`
    : "このカードは取り下げ済みです。代わりのカードが無いので、発言は総司令塔の受け箱へ回します。";
}

/**
 * 取り下げたカード(代わりが無い)への発言を、書かずに総司令塔の受け箱へ積む。
 * 実際に積めた時だけ ok を返す(積めなければ「回しました」と嘘を言わない。2026-11-22 出口レビュー指摘4)。
 */
export async function forwardHiddenQuestion(
  dir: string,
  target: CardChatTarget,
  text: string,
  deps: {
    readCoordinator?: () => string | null;
    enqueue?: (input: { dest: string; text: string }) => Promise<boolean>;
  } = {},
): Promise<{ ok: boolean; message: string }> {
  const dest = coordinatorDestFor(deps.readCoordinator);
  if (!dest) {
    return {
      ok: false,
      message: "このカードは取り下げ済みです。総司令塔の宛先が読めないので送れませんでした。",
    };
  }
  const rows = boxRows(dir);
  const id = (target.id ?? "").trim();
  const own =
    rows.find((r) => (r.t === "item" || !r.t) && field(r, "id") === id) ??
    rows.find(
      (r) =>
        (r.t === "item" || !r.t) &&
        hiddenCardIds(rows).has(field(r, "id")) &&
        field(r, "key") === (target.key ?? "").trim(),
    );
  const subject = own ? field(own, "subject") : "";
  const enqueue = deps.enqueue ?? enqueueFromPane;
  const ok = await enqueue({
    dest,
    text: hiddenForwardText(target, id || (own ? field(own, "id") : ""), subject, text.trim()),
  });
  return ok
    ? { ok: true, message: "このカードは取り下げ済みでした。発言は総司令塔の受け箱へ回しました。" }
    : {
        ok: false,
        message:
          "このカードは取り下げ済みです。総司令塔の受け箱へ回せませんでした。総司令塔のスレへ直接送ってください。",
      };
}

export function readCardChat(
  dir: string,
  target: CardChatTarget,
  opts: { topic?: boolean } = {},
  preRead?: Record<string, unknown>[],
): CardChatMessage[] {
  const rows = preRead ?? boxRows(dir);
  // 取り下げたカードの会話は出さない(一覧から消えたカードのチャット欄が残って見えていた。2026-11-22)。
  if (isHiddenTarget(rows, target)) return [];
  const keys = targetKeys(target);
  const all = [...boxMessages(rows, keys), ...legacyMessages(dir, keys)];
  // 「この話題だけ」では受領(ack)を会話に入れない(返事はsayだけ)。
  const out = opts.topic ? all.filter((m) => m.by !== "ack") : all;
  // 同じ ts なら質問が先、返答が後
  const roleOrder = (m: CardChatMessage) => (m.role === "user" ? 0 : 1);
  out.sort((a, b) => a.ts - b.ts || roleOrder(a) - roleOrder(b));
  return out.slice(-MESSAGES_SHOWN);
}
