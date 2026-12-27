/**
 * 窓口Bの右側の「ぼくの指示がいまどうなっているか」の**表示の決まり**(純粋な関数だけ)。
 *
 * どの指示がどの状態かは Python(`antigravity/utils/window_b_instruction_panel.py`)が決める。
 * ここが持つのは表示の規則だけ: 取れなかったときの扱い・並び・開く場所。
 *
 * Node/React のどちらのAPIも使わない(両ランタイムが import する)。
 */
import {
  WINDOW_B_JOB_STATE,
  WINDOW_B_KIND,
  type WindowBInstruction,
  type WindowBInstructionsOutput,
} from "./contract.js";
import { openJobCount } from "./windowb-band.js";

/**
 * 窓口(旧窓口B)のスレIDは直書きしない。サーバーが役の登録
 * Python と同じ順(`windows/B.id` → `fable_window.id`)で読み、両候補を返して解決し、クライアントへ渡す
 * (`shared/contract.ts` の `windowBAgentRpc` / `server/windowb-agent.ts`)。
 * ここにIDの定数は置かない(登録が変わっても再組み立てなしで開ける先が変わる)。
 */

/** PC幅の下限(ホストの compact 境界と同じ720px)。 */
export const WIDE_MIN_WIDTH = 720;

/**
 * 画面に出す一覧を決める。
 * - 新しい取得が成功した → それを使う(error は消す)
 * - 失敗した → **前回取れた一覧を残し**、error だけ出す(取れない瞬間に「0件」へ戻すと、
 *   指示が消えたように見える)。まだ一度も取れていなければ null(= 空ではなく「取れない」)。
 */
export function keepLastOnFailure(
  previous: WindowBInstructionsOutput | null,
  next: { ok: true; data: WindowBInstructionsOutput } | { ok: false; error: string },
): { data: WindowBInstructionsOutput | null; error: string | null } {
  if (next.ok) return { data: next.data, error: null };
  return { data: previous, error: next.error };
}

/** 見出しに出す短い要約。「N件」だけだと赤の有無を読むのに一覧を目で数えることになる。 */
export function summarize(data: WindowBInstructionsOutput | null): string {
  if (!data) return "読み込めていません";
  const parts = [`${openJobCount(data)}件`];
  if (data.alerts > 0) parts.push(`赤 ${data.alerts}`);
  if (data.warns > 0) parts.push(`未登録 ${data.warns}`);
  return parts.join(" / ");
}

/**
 * PC幅のパネルの見出しに出す追加の件数。PC幅は会話の上の帯(`bandText`)が「指示 N件・赤N」を
 * 出しているので、同じ件数をパネルの見出しでも繰り返さない(2026-11-07 指摘「同じ146件が3か所」)。
 * 帯に無い「未登録」だけを返し、無ければ null。
 */
export function summarizeExtras(data: WindowBInstructionsOutput | null): string | null {
  if (!data || data.warns <= 0) return null;
  return `未登録 ${data.warns}`;
}

/**
 * 見出しに出す件数。PC幅は帯と重ならないよう「未登録」だけ、狭い幅は件数と赤を出す。
 * 狭い幅で一覧を上限で切っているときは、下の「全N件中 上位M件を表示」が件数を出すので、
 * 見出しでは件数を繰り返さない(2026-11-07 指摘「iPhone幅で154件が2回」)。
 */
export function headCountText(
  data: WindowBInstructionsOutput | null,
  wide: boolean,
): string | null {
  if (!data) return summarize(null);
  if (wide) return summarizeExtras(data);
  const parts: string[] = [];
  if (truncationNote(data) === null) parts.push(`${openJobCount(data)}件`);
  if (data.alerts > 0) parts.push(`赤 ${data.alerts}`);
  if (data.warns > 0) parts.push(`未登録 ${data.warns}`);
  return parts.length > 0 ? parts.join(" / ") : null;
}

/**
 * 見せ方に合わせた一覧の行(取得前は空)。既定は新しい順。状態順のときは `rowOrder`(赤 → 判断待ち …)を使う。
 */
export function visibleRows(
  data: WindowBInstructionsOutput | null,
  mode: ListMode,
  sort: SortMode = "newest",
): WindowBInstruction[] {
  if (!data) return [];
  if (sort === "status") return filterByMode(rowOrder(data.items), mode);
  // 既定(新しい順)は、赤(受信箱に届いた)を日時に関係なく先頭の群に置き、その中を新しい順にする。
  // 純粋な時刻順にすると赤が日時の古い指示の後ろへ埋もれ、「赤 N」の見出しと食い違う
  // (2026-11-24 出口レビュー指摘1)。仕事の行の「止まっている」と同じ扱い。
  // 古い順は「古い指示から見る」ための並びなので、時刻だけで並べる(赤を先頭へ寄せない)。
  // 時刻は行に出す日時(`atText`)の元と同じ。欠け・0 は「一番古い」(jobAt と同じ規約)。
  const rows = sortBy(
    data.items,
    sort,
    (r) => (typeof r.at === "number" && r.at > 0 ? r.at : 0),
    sort === "newest" ? alertRank : () => 0,
  );
  return filterByMode(rows, mode);
}

/** 一覧の並び。赤 → 判断待ち → 未登録 → その他 → 完了。同じ群の中は Python の並びのまま(安定ソート)。 */
export function rowOrder<
  T extends { alert: string | null; warn: string | null; kind: string; stalled?: boolean },
>(rows: readonly T[]): T[] {
  return rows
    .map((r, i) => ({ r, i }))
    .sort((a, b) => rank(a.r) - rank(b.r) || a.i - b.i)
    .map((x) => x.r);
}

/** 並びの群(小さいほど上)。 */
function rank(row: {
  alert: string | null;
  warn: string | null;
  kind: string;
  stalled?: boolean;
}): number {
  if (row.alert) return 0;
  if (row.kind === WINDOW_B_KIND.judgment) return 1;
  // 止まっている(長く動きがない進行中)は、普通の作業中より上。完了は止まりに数えない。
  if (row.stalled && row.kind !== WINDOW_B_KIND.done) return 2;
  // 「届いたか」そのものが知りたいことなので、届いたか不明・返事なしは状態の順で後ろへ回さない。
  if (row.kind === WINDOW_B_KIND.unknown || row.kind === WINDOW_B_KIND.noReply) return 2;
  if (row.warn) return 3;
  if (row.kind === WINDOW_B_KIND.done) return 5;
  return 4;
}

/**
 * 一覧のうち何件を出しているか。上限で切ったと分からないと「出ている範囲で赤が無い」と読み違える。
 * 注意書き全体を最大2行に収めるため、長い説明は添えず1行に収まる長さにする(並び順は既定が新しい順で
 * 赤が先頭に固定で無いため、切り詰めの注記は「上位」= 先頭から何件か、と読める短い文に留め、
 * 並びの説明は `sortNote` に任せる。2026-11-23)。
 */
export function truncationNote(data: WindowBInstructionsOutput, omitTotal = false): string | null {
  if (data.total <= data.items.length) return null;
  // PC幅は会話の上の帯が「指示 N件」を出しているので、件数を繰り返さない(2026-11-07 指摘
  // 「PCの指示一覧で157件が2か所」)。狭い幅は帯が件数を出さないため、ここで全件数を出す。
  return omitTotal
    ? `上位${data.items.length}件を表示`
    : `全${data.total}件中 上位${data.items.length}件を表示`;
}

function clock(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/**
 * 一覧を開く場所。PC幅は右カラム、iPhone幅は主ペイン(全画面。戻るで閉じる)。
 */
export function paneLocation(width: number): "right" | "workspace" {
  return width >= WIDE_MIN_WIDTH ? "right" : "workspace";
}

/** これより古い読み出しは「古い表示」として目立たせる(2026-10-30 依頼「15分より古いとき」)。 */
export const STALE_AFTER_MS = 15 * 60_000;

/**
 * 「古い表示(HH:MM時点)」の一行。読み出した時刻が `now` より15分以上前なら出す(それ以外は null)。
 * 30秒ごとに引き直すので、普通はここに来ない。来るのは引き直しが止まったとき=古い「作業中」が
 * そのまま正常に見えてしまうときで、黙って出し続けない。
 */
export function staleNotice(data: WindowBInstructionsOutput, now: number): string | null {
  if (now - data.generatedAt < STALE_AFTER_MS) return null;
  return `古い表示(${clock(data.generatedAt)}時点)`;
}

/**
 * 窓口の候補から、いま選ぶ1つを決める(純関数)。候補は Python と同じ順
 * (`windows/B.id` → `fable_window.id`)でサーバーが返す。選ぶのは「一覧に居て
 * アーカイブされていない最初の1つ」だけ。面板に渡すIDもこの1つだけにする
 * (両方の窓口には出さない)。
 */
export function pickWindowBAgentId(
  candidates: readonly string[],
  listed: readonly { id: string; archivedAt?: string | null }[],
): string {
  const alive = new Set(listed.filter((e) => !e.archivedAt).map((e) => String(e.id).toLowerCase()));
  for (const c of candidates) {
    const id = String(c).toLowerCase();
    if (id && alive.has(id)) return id;
  }
  return "";
}

/**
 * 「スレが無い」理由の1行(純関数)。判定は {@link searchWindowBWorkspaceInListings} の中へ寄せた
 * (使われない判定を二重に持たない。指摘4=4b)。
 * - 全ホストで引けて全部に無い →「登録のスレが見つかりません」
 * - 一覧を引けなかったホストがある / 1台も見ていない →「一覧を確かめられないホストがあります」(断定しない)
 * - スレはあるがワークスペースが無い →「スレのワークスペースがありません」
 */
function windowBThreadNoticeLine(kind: "missing" | "unknown" | "no_workspace"): string {
  if (kind === "missing") return "指示一覧を開けませんでした(登録のスレが見つかりません)";
  if (kind === "no_workspace")
    return "指示一覧を開けませんでした(スレのワークスペースがありません)";
  return "指示一覧を開けませんでした(一覧を確かめられないホストがあります)";
}

/**
 * 登録側の理由と探索側の理由を1行へ合成する純関数(状態遷移の試験対象)。
 * 表示は「登録側 || 探索側」: 登録が読めないときは探索側で上書きせず登録側を残す。
 * 登録が読めたら登録側だけが消え、探索側の理由はそのまま出る。
 */
export function windowBDisplayedNotice(registrationNotice: string, searchNotice: string): string {
  return registrationNotice || searchNotice;
}

/**
 * 状態遷移の純関数(試験 (ア)(ウ) などがこの入出力で確かめる):
 * - 候補が空のときは探索側の理由を更新しない(登録なしで「無い」と誤断定しない)。
 * - 候補があるときは探索側の理由をそのまま置き換える(見つかったら空に戻る)。
 */
export function windowBSearchNoticeAfter(
  candidates: readonly string[],
  previousSearchNotice: string,
  resultNotice: string,
): string {
  if (candidates.length === 0) return previousSearchNotice;
  return resultNotice;
}

/**
 * 進行中の探索を「同じ世代のときだけ」共有する判定の純関数。
 * 候補が変わって世代が進んだら、古い世代の探索へ相乗りせず新しい探索を始める。
 * 古い探索が後から終わっても、世代の不一致で結果を反映しない側へ倒れる。
 */
export function windowBShouldShareSearch(
  inFlightGeneration: number | null,
  currentGeneration: number,
): boolean {
  return inFlightGeneration !== null && inFlightGeneration === currentGeneration;
}

/** 一覧の見せ方。active=完了を隠す(既定) / done=完了だけ(直近3日。Python が返す範囲)。 */
export type ListMode = "active" | "done";

/**
 * 見せ方に合わせて行を絞る。完了の判定は Python の状態の語(WINDOW_B_KIND.done)と一致させる。
 * 「完了だけ」の間も、判断待ち・赤・橙の行は隠さない(置きっぱなしで新しい判断待ちが見えなくなるのを防ぐ。
 * 2026-10-30 出口レビュー指摘7a)。「完了報告待ち」は完了ではないので、どちらの見せ方でも隠さない。
 */
export function filterByMode<
  T extends { kind: string; alert?: string | null; warn?: string | null },
>(rows: readonly T[], mode: ListMode): T[] {
  return rows.filter((r) => {
    const isDone = r.kind === WINDOW_B_KIND.done;
    if (mode === "active") return !isDone;
    return (
      isDone ||
      Boolean(r.alert) ||
      Boolean(r.warn) ||
      r.kind === WINDOW_B_KIND.judgment ||
      r.kind === WINDOW_B_KIND.reportPending
    );
  });
}

/** 「完了だけ」ボタンの文字(件数つき)。 */
export function doneButtonText(mode: ListMode, doneCount: number): string {
  return mode === "done" ? "一覧にもどる" : `完了だけ(${doneCount})`;
}

/** 絞った結果が空のときの文。 */
export function emptyText(mode: ListMode): string {
  return mode === "done" ? "直近3日の完了はありません" : "進行中の指示はありません";
}

export type InstructionRoute = NonNullable<WindowBInstruction["routes"]>[number];

/** カードを閉じているときに出す項目の数。残りは「ほかN項目」にまとめる(押すと全部開く)。 */
export const ROUTES_COLLAPSED = 3;

/**
 * 項目1行の「振り先と進み具合」。例: `1. 画像を出す ・ 子スレ「実装スレ」 ・ 実装中`。
 * 進み具合は、完了なら「完了」、子スレなら子スレの自己申告の状態(登録簿に居なければ「状態不明」)、
 * それ以外は依頼台帳の状態。種別が空なら「まだ振っていない」(振り先が付くまで空のまま)。
 */
export function routeText(r: InstructionRoute): string {
  const dest = r.dest === "" ? "まだ振っていない" : r.dest;
  const wrapped = r.dest === "子スレ" ? `「${r.assignee}」` : `(${r.assignee})`;
  const who = r.assignee ? wrapped : "";
  let progress = r.status;
  if (r.done) progress = "完了";
  else if (r.dest === "子スレ") progress = r.childStatus ?? "状態不明";
  return [`${r.no}. ${r.summary}`.trimEnd(), `${dest}${who}`, progress]
    .filter(Boolean)
    .join(" ・ ");
}

/** 項目行の出し分け。画面は開いたときだけ呼ぶ(閉じたカードは日付とタイトルだけ)。閉じ側の分岐は互換のため残す。 */
export function visibleRoutes(
  routes: readonly InstructionRoute[] | undefined,
  open: boolean,
): { shown: InstructionRoute[]; hidden: number } {
  const all = routes ?? [];
  if (open || all.length <= ROUTES_COLLAPSED) return { shown: [...all], hidden: 0 };
  return { shown: all.slice(0, ROUTES_COLLAPSED), hidden: all.length - ROUTES_COLLAPSED };
}

/** 「N分前 / N時間前 / N日前」。未来や不正な値は空。 */
export function agoText(lastAtSec: number | undefined, nowMs: number): string {
  if (lastAtSec === undefined) return "";
  const diff = Math.floor((nowMs - lastAtSec * 1000) / 60_000);
  if (diff < 0) return "";
  if (diff < 60) return `${Math.max(diff, 1)}分前`;
  if (diff < 60 * 24) return `${Math.floor(diff / 60)}時間前`;
  return `${Math.floor(diff / (60 * 24))}日前`;
}

/** カードの段階名。古いサーバ(stage 無し)は状態の語のまま。 */
export function stageText(item: { stage?: string; kind: string }): string {
  return item.stage ?? item.kind;
}

/** 担当と最後に動いた時刻の1行(閉じたカードにも出す)。例: `担当: 家族版出荷13 ・ 最後の動き 11/07 16:32(16時間前)`。 */
export function ownerLine(
  item: { assigneeText: string; lastText?: string; lastAt?: number },
  nowMs: number,
): string {
  const who = `担当: ${plainAssignee(item.assigneeText.replace(/^\(担当未定\)$/, ""))}`;
  if (!item.lastText) return who;
  const ago = agoText(item.lastAt, nowMs);
  // 「最｜後の動き」のように語の途中で折れないよう、この語は全体を繋ぐ(U+2060)。
  // 区切りの「・」も語側に繋ぎ、折り返すときは担当の後ろで切る(行末に「・」だけ残さない)。
  return `${who} ⁠・⁠最⁠後⁠の⁠動⁠き ${item.lastText}${ago ? `(${ago})` : ""}`;
}

/** 隠した自動送信の短い一言。0件なら null。 */
export function hiddenAutoText(data: WindowBInstructionsOutput | null): string | null {
  const n = data?.hiddenAuto?.count ?? 0;
  return n > 0 ? `自動送信・スレ間の連絡${n}件は非表示` : null;
}

/** 閉じたカードのタイトル。要約(title)が空なら全文の1行目。逐語でない要約は作らない。 */
export function rowTitle(item: { title: string; text: string }): string {
  if (item.title.trim() !== "") return plainTitle(item.title);
  const firstLine =
    item.text
      .split("\n")
      .find((l) => l.trim() !== "")
      ?.trim() ?? "";
  return plainTitle(firstLine);
}

/** 語の区切りを出すための分割器(無い環境では何もしない)。 */
interface WordSegmenter {
  segment(input: string): Iterable<{ segment: string; isWordLike?: boolean }>;
}

const WORD_SEGMENTER: WordSegmenter | null =
  typeof Intl !== "undefined" && "Segmenter" in Intl
    ? new (
        Intl as unknown as {
          Segmenter: new (locale: string, opts: { granularity: string }) => WordSegmenter;
        }
      ).Segmenter("ja", { granularity: "word" })
    : null;

/** 語中の字を繋ぐ見えない字(WORD JOINER)。ここでは折れなくなる。 */
const WORD_JOINER = "\u2060";

/** 語として繋ぐ対象(かな・漢字)。英数字の語は繋がない(URL などが折れなくなるのを避ける)。 */
const CJK_WORD = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uff66-\uff9f]/;

/** ひらがなだけの語(助詞・助動詞・接尾辞)。前の語に付けて1語として扱う。 */
const HIRAGANA_ONLY = /^[぀-ゟ]+$/;

/** 行末に置いてよいが、行頭に来ると読みにくい閉じ括弧。前の語に付ける。 */
const CLOSER = /^[）)」』】〉》]+$/;

/** 行頭に来てもよいが、行末に置くと宙に浮く開き括弧。直後の語を付ける。 */
const OPENER = /^[（(「『【〈《]+$/;

/** 折り目を作ってよい最短の長さ(字)。これ未満で折ると文節が細切れに見える。 */
const MIN_BREAK_CHARS = 5;

/** 繋いだ語の上限(字)。これを超えると折り目が無くなって、はみ出す危険が出る。 */
const MAX_JOINED_CHARS = 24;

/** 1つの語(または区切り)の素性。折り目を付けてよいかを判断する材料。 */
interface Piece {
  text: string;
  cjk: boolean;
  /** 英数字の語で、その連なりに数字が入っている(「23GB」「2」)。直後の助詞・漢字語を離さない。 */
  ascii: boolean;
  particle: boolean;
  open: boolean;
  space: boolean;
}

/** 直前の語と繋ぐか(繋ぐ=その間に折り目を作らない)。 */
function shouldGlue(piece: Piece, prev: Piece, run: number, minBreak: number): boolean {
  if (prev.space) return false;
  if (piece.particle || CLOSER.test(piece.text)) return true; // 助詞・閉じ括弧は行頭に置かない
  if (piece.cjk && prev.open) return true; // 開き括弧だけが行末に残るのを防ぐ
  if (piece.cjk && prev.ascii) return true; // 「23GBの」「2誤り」は離さない
  if (!piece.cjk || !prev.cjk) return false;
  const breakHere = prev.particle && run >= minBreak;
  return !breakHere && run + piece.text.length <= MAX_JOINED_CHARS;
}

/**
 * 題や本文の折り返し位置を語の区切りへ寄せる。日本語は語の間に空白が無いため、既定では
 * 「完了ボタ／ン」のように語の途中で割れる(2026-11-07 指摘)。CSS の `word-break: auto-phrase` は
 * 効かなかったので、語の中の字を WORD JOINER で繋いで語中に折り目を作らせない。
 *
 * 語の区切り(Intl.Segmenter)は「確かめ｜て」「注意｜帯」のように活用や熟語の途中でも切れるため、
 * **助詞・助動詞(ひらがなだけの語)の直後**だけを折り目にする。助詞の手前で折ると行頭が
 * 「て」「の」になり、熟語の途中で折ると「注意／帯」になるため、どちらも避ける。
 */
export function joinTitleWords(text: string, minBreak: number = MIN_BREAK_CHARS): string {
  if (!WORD_SEGMENTER) return text;
  let out = "";
  let run = 0; // 直前に繋いだ語の字数
  let prev: Piece = {
    text: "",
    cjk: false,
    ascii: false,
    particle: false,
    open: false,
    space: true,
  };
  for (const part of WORD_SEGMENTER.segment(text)) {
    const s = part.segment;
    const word = part.isWordLike === true;
    const cjk = word && CJK_WORD.test(s);
    const piece: Piece = {
      text: s,
      cjk,
      ascii: word && !cjk && /[0-9A-Za-z]/.test(s),
      particle: cjk && HIRAGANA_ONLY.test(s),
      open: !word && OPENER.test(s),
      space: s.trim() === "",
    };
    const glue = shouldGlue(piece, prev, run, minBreak);
    const inside = cjk && (s.length > 1 || piece.particle) ? Array.from(s).join(WORD_JOINER) : s;
    out += (glue ? WORD_JOINER : "") + inside;
    if (!cjk) {
      run = 0;
    } else if (glue) {
      run += s.length;
    } else {
      run = s.length;
    }
    // 「23」「GB」のように分かれて出てきても、間に空白が無ければ同じ英数字の連なりとみなす。
    if (piece.ascii) piece.ascii = prev.ascii || /[0-9]/.test(s);
    prev = piece;
  }
  return out;
}

/** 先頭に付いた台帳の整理番号(半角英数の4桁前後。例 `140c完了の確認`)。 */
const LEADING_CARD_ID = /^[0-9a-f]{3,8}(?=[^\s0-9a-f])/i;

/** 末尾の括弧つき番号(例 `完了の確認(#261)`)。 */
const TRAILING_NUMBER = /[（(]#?\d+[)）]\s*$/;

/** 題が「(リンク)」だけの行。中身がリンクだけの依頼で、題として読めない。 */
const LINK_ONLY = /^[（(]?\s*(リンク|link)\s*[)）]?$/i;

/**
 * 一覧に出す題を平易にする(2026-11-06 ユーザー指摘「内部ID風の語が出ている。平易な語へ」)。
 * 台帳の整理番号(`140c` など)と末尾の番号(`(#261)`)は画面では意味が読めないので落とす。
 * 落とした結果が空になるなら元の題をそのまま返す(題を消さない)。
 */
export function plainTitle(raw: string): string {
  const s = raw.trim();
  if (LINK_ONLY.test(s)) return "リンクの依頼";
  const cut = s.replace(LEADING_CARD_ID, "").replace(TRAILING_NUMBER, "").trim();
  return cut !== "" ? cut : s;
}

/** 担当の列に出す語の上限(字)。上流は題名を繋ぐので、折りたたみ行では長すぎると読めない。 */
export const ASSIGNEE_MAX_CHARS = 40;

/**
 * 担当の列に出す語。中身が英数のIDだけなら、そのまま出さず「担当のスレ」と言い換える。
 * 空・上流の穴埋め語(none 等)は「担当未定」。上流は空の題名を「・」で繋ぐため、
 * 先頭・末尾に残る区切りや題名の切れ端(「}」)は落とし、長すぎる語は末尾を省略する。
 */
export function plainAssignee(raw: string): string {
  const s = raw
    .trim()
    .replace(/^[・}\s]+/, "")
    .replace(/[・\s]+$/, "");
  if (s === "" || /^(none|null|undefined|n\/a|-)$/i.test(s)) return "担当未定";
  const one = /^[0-9a-f]{6,}$/i.test(s) ? "担当のスレ" : s;
  return one.length > ASSIGNEE_MAX_CHARS ? `${one.slice(0, ASSIGNEE_MAX_CHARS)}…` : one;
}

/** 一覧の上に出す注意書きの最大行数(2026-11-06 指摘「PC3行/iPhone4行ある。短く」)。 */
export const NOTICE_MAX_LINES = 2;

/** 注意書き(技術的な説明)を、画面で読める短い平易な行に直す規則。当たらなければ原文のまま。 */
const NOTICE_SHORT: Array<[RegExp, (m: RegExpMatchArray) => string]> = [
  [/同じ鍵の依頼が\s*(\d+)\s*件/, (m) => `同じ依頼${m[1]}件は1つにまとめて表示`],
  [
    /日付の無い依頼\s*(\d+)\s*件.*日付を決められない/,
    (m) => `日付の分からない依頼${m[1]}件は非表示`,
  ],
  [
    /日付の無い依頼\s*(\d+)\s*件.*日付の印から/,
    (m) => `日付の分からない依頼${m[1]}件は前後の印から補完`,
  ],
];

/**
 * 注意書きを最大 `maxLines` 行に収める。溢れた分は最後の行に「ほかN件」と添える
 * (行を増やすと一覧の頭が埋まって、肝心の指示が見えなくなる)。
 *
 * `maxLines` を渡せるのは、切り詰めの注記(「全177件中 上位100件を表示」)と合わせて
 * 注意書き全体を2行に収めるため。呼び出し側が残りの行数を渡す。
 */
export function noticeLines(
  notices: readonly string[],
  maxLines: number = NOTICE_MAX_LINES,
): string[] {
  const lines = notices
    .map((n) => {
      for (const [re, short] of NOTICE_SHORT) {
        const m = n.match(re);
        if (m) return short(m);
      }
      return n.trim();
    })
    .filter((l) => l !== "");
  const limit = Math.max(1, maxLines);
  if (lines.length <= limit) return lines;
  const shown = lines.slice(0, limit);
  const rest = lines.length - limit;
  shown[limit - 1] = `${shown[limit - 1]} ほか${rest}件`;
  return shown;
}

// ---------------------------------------------------------------- 仕事単位の行(2026-11-09)

/**
 * 仕事単位の行。1行=1つの仕事(依頼ID・担当スレ)。同じ子スレに振られた複数の指示は children に束ねる。
 * 古いサーバは jobs を返さない(画面は従来の items をそのまま出す)。
 */
export type WindowBJob = NonNullable<WindowBInstructionsOutput["jobs"]>[number];

/** 仕事の並び(止まっている → ユーザー待ち → 進行中 → 済み)。知らない語は進行中の側に置く。 */
export function jobStateRank(state: string): number {
  if (state === WINDOW_B_JOB_STATE.stalled) return 0;
  if (state === WINDOW_B_JOB_STATE.waiting) return 1;
  if (state === WINDOW_B_JOB_STATE.working) return 2;
  return state === WINDOW_B_JOB_STATE.done ? 4 : 3;
}

/**
 * 見せ方に合わせた仕事の行。既定(active)は済みを隠し、下の「済み(n)」ボタンで済みだけを見せる。
 * 並びは `sort`(既定=新しい順)。状態順のときはサーバの並びが崩れていても画面で直す。
 */
export function visibleJobs(
  data: WindowBInstructionsOutput | null,
  mode: ListMode,
  sort: SortMode = "newest",
): WindowBJob[] {
  const jobs = data?.jobs;
  if (!jobs) return [];
  return sortBy(
    jobs.filter((j) =>
      mode === "active" ? j.state !== WINDOW_B_JOB_STATE.done : j.state === WINDOW_B_JOB_STATE.done,
    ),
    sort,
    (j) => jobAt(j),
    // 状態の序列は状態順のときだけ。時刻の並びでは止まっている仕事を先へ寄せず、
    // 「新しい順=指示した時刻の新しいものが上」から外れないようにする(2026-11-24)。
    sort === "status" ? (j) => jobStateRank(j.state) : () => 0,
  );
}

/**
 * 仕事の行の「指示した時刻」。行に出す日時(`atText`)と同じ元を使う(並びと表示を食い違わせない)。
 * 古い台帳の行は `at` が欠けるので、束ねた指示の最も古い時刻で代用し、それも無ければ 0(=一番古い)。
 */
export function jobAt(job: { at?: number; children?: readonly { at?: number }[] }): number {
  if (typeof job.at === "number" && job.at > 0) return job.at;
  const kids = (job.children ?? [])
    .map((c) => c.at)
    .filter((t): t is number => typeof t === "number" && t > 0);
  return kids.length > 0 ? Math.min(...kids) : 0;
}

/** 一覧の並び。newest=指示した時刻の新しい順 / oldest=古い順 / status=状態の順(同状態は元の順)。 */
export type SortMode = "newest" | "oldest" | "status";

/** 並びの選択肢(画面の切り替えに出す順)。 */
export const SORT_MODES: readonly SortMode[] = ["newest", "oldest", "status"];

/** 並びの名前(切り替えのボタンと、読み上げ)。 */
export function sortLabel(mode: SortMode): string {
  if (mode === "oldest") return "古い順";
  if (mode === "status") return "状態順";
  return "新しい順";
}

/** 並びの選択肢の説明(押したときに何が起きるかを1行で)。 */
export function sortHint(mode: SortMode): string {
  if (mode === "oldest") return "指示した時刻の古い順";
  if (mode === "status") return statusHint;
  return "指示した時刻の新しい順";
}

/**
 * 状態順の説明。並べ方の元が経路で違う(仕事の行=止まっている/ユーザー待ち/…、仕事の行が無い古いサーバ=
 * 赤/判断待ち/… の `rowOrder`)ので、どちらの経路でも正しい文にする(2026-11-23 出口レビュー指摘2)。
 */
const statusHint = "止まっている・赤が先";

/**
 * 新しい順の第1段の序列。指示の行は赤(要対応)を日時に関係なく先頭の群へ置く
 * (見出しの「赤 N」と食い違わせない)。古い順・状態順では使わない。
 */
function alertRank(row: { alert?: string | null }): number {
  return row.alert ? 0 : 1;
}

/**
 * 並び替えの注記。並びの名前から読み取れない第1段を1行で伝える。
 * 指示の行の新しい順だけ、赤が日時に関係なく先頭に来るので、そのこと1行を添える。
 * 仕事の行(止まっている・赤が先頭)と古い順・状態順は、並びの名前どおりなので出さない。
 */
export function sortNote(sort: SortMode, hasJobs = false): string | null {
  if (sort !== "newest" || hasJobs) return null;
  return "赤の指示は、日時に関係なく先頭に出ます";
}

/** 知らない値・壊れた値は既定(新しい順)へ倒す。 */
export function asSortMode(value: unknown): SortMode {
  return SORT_MODES.includes(value as SortMode) ? (value as SortMode) : "newest";
}

/** 選んだ並びを覚える端末の置き場。 */
export const SORT_STORAGE_KEY = "topos.windowb.instructions.sort";

/** localStorage のうち使う2つ(試験で偽物を渡せるよう形だけ縛る)。 */
export interface SortStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** 覚えた並びを読む。Storage が無い・読めない・知らない値なら既定(新しい順)。 */
export function loadStoredSort(storage: SortStorage | null | undefined): SortMode {
  try {
    return asSortMode(storage?.getItem(SORT_STORAGE_KEY));
  } catch {
    return "newest";
  }
}

/** 並びを覚える。書けないときは false(一覧はそのまま動かす)。 */
export function saveStoredSort(storage: SortStorage | null | undefined, mode: SortMode): boolean {
  try {
    if (!storage) return false;
    storage.setItem(SORT_STORAGE_KEY, mode);
    return true;
  } catch {
    return false;
  }
}

/**
 * 並べ替え。`time` は指示した時刻(epoch秒)。`rank` は第1段の序列(小さいほど上)で、
 * 状態順では状態の序列、新しい順/古い順では「上に出すべき行」(赤・止まっている)を 0 にする。
 * つまり時刻順でも、先頭に出すべき行は日時に関係なく群として先に来る。
 * 同じ値どうしは元の並び(サーバの並び=安定)を保つ。
 */
function sortBy<T>(
  rows: readonly T[],
  sort: SortMode,
  time: (row: T) => number,
  rankOf: (row: T) => number,
): T[] {
  const keyed = rows.map((row, i) => ({ row, i }));
  const byRank = (a: { row: T }, b: { row: T }) => rankOf(a.row) - rankOf(b.row);
  if (sort === "status") {
    return keyed.sort((a, b) => byRank(a, b) || a.i - b.i).map((x) => x.row);
  }
  const sign = sort === "oldest" ? 1 : -1;
  return keyed
    .sort((a, b) => byRank(a, b) || sign * (time(a.row) - time(b.row)) || a.i - b.i)
    .map((x) => x.row);
}

/**
 * 見出しの件数。数えるのは**動いている仕事**の数で、指示の数ではない
 * (2026-11-09「補助スレが20個しか立ってないのに指示が30個もあります」)。
 */
export function jobCountText(data: WindowBInstructionsOutput | null): string | null {
  const c = data?.jobCounts;
  if (!c) return null;
  const n = (k: string) => c[k] ?? 0;
  return [
    `止まっている ${n(WINDOW_B_JOB_STATE.stalled)}`,
    `ユーザー待ち ${n(WINDOW_B_JOB_STATE.waiting)}`,
    `進行中 ${n(WINDOW_B_JOB_STATE.working)}`,
  ].join(" / ");
}

/** 「済み」の折りたたみボタンの文字。 */
export function jobDoneButtonText(mode: ListMode, doneCount: number): string {
  return mode === "done" ? "一覧にもどる" : `済み(${doneCount}件)`;
}

/** 仕事の一覧が空のときの文。 */
export function jobEmptyText(mode: ListMode): string {
  return mode === "done" ? "直近3日の済みはありません" : "動いている仕事はありません";
}

/** 行に出す「指示N件」(1件なら出さない)。 */
export function jobCountLabel(job: { count: number }): string | null {
  return job.count > 1 ? `指示${job.count}件` : null;
}

/** 子の状態の語(古いサーバは jobState が無いので状態の語で出す)。 */
export function jobChildStateText(child: {
  jobState?: string;
  stage?: string;
  kind?: string;
}): string {
  const state = child.jobState;
  if (state === WINDOW_B_JOB_STATE.done) return "済み";
  if (state === WINDOW_B_JOB_STATE.waiting) return "ユーザー待ち";
  if (state === WINDOW_B_JOB_STATE.stalled) return "止まっている";
  if (state === WINDOW_B_JOB_STATE.working) return "進行中";
  return child.stage ?? child.kind ?? "";
}

/** ホスト1台分の窓口候補の登録状況(巡回側が集める)。entries が null は「引けなかった」。 */
export interface WindowBHostListing {
  entries: readonly { id: string; workspaceId?: string; archivedAt?: string | null }[] | null;
}

/**
 * 全ホストの巡回結果をまとめる純関数(ホストの取得は呼び手が行う)。
 * - オンラインでないホストは呼び手が entries=null として渡す(「引けなかった」に数える)。
 * - 候補から「居てアーカイブされていない最初の1つ」を選び、そのワークスペースを返す。
 * - 見つからなければ3値判定で1行を返す(found のときだけ空)。
 */
export function searchWindowBWorkspaceInListings(
  candidates: readonly string[],
  listings: readonly WindowBHostListing[],
): { workspaceId: string | null; notice: string; pickedId: string } {
  const listedPerHost: (readonly string[] | null)[] = listings.map((l) =>
    l.entries ? l.entries.map((e) => String(e.id)) : null,
  );
  const allEntries = listings.flatMap((l) => l.entries ?? []);
  const picked = pickWindowBAgentId(candidates, allEntries);
  if (picked) {
    const entry = allEntries.find((e) => String(e.id).toLowerCase() === picked && !e.archivedAt);
    if (entry?.workspaceId) return { workspaceId: entry.workspaceId, notice: "", pickedId: picked };
    // スレは見つかったがワークスペースが無いときは専用の1行を出す(無言で開けないままにしない)。
    return { workspaceId: null, notice: windowBThreadNoticeLine("no_workspace"), pickedId: picked };
  }
  // 生きている候補が1つも無いとき(picked 空): 候補があり全ホストで引けていれば「無い」。
  // 候補自体が無い/引けなかったホストがある/1台も見ていないときは断定しない。
  const kind: "missing" | "unknown" =
    candidates.length > 0 && listedPerHost.length > 0 && listedPerHost.every((ids) => ids !== null)
      ? "missing"
      : "unknown";
  return { workspaceId: null, notice: windowBThreadNoticeLine(kind), pickedId: picked };
}
