/**
 * サイドバー下部バーの項目と、確認箱の中のタブの出し分け。
 *
 * 並びは幅で出し分ける(2026-11-12 ユーザー指示・2026-12-15 再決定):
 *   PC幅   : スレ一覧 → ユーザー判断 → 通知 → 指示一覧 → バグ報告 → 構想一覧 → 三点リーダ(設定)
 *   iPhone幅: ユーザー判断 → バグ報告 → 構想一覧 → 通知 → 指示一覧 → 三点リーダ(設定)
 * 並びと出し分けの正本はホスト `packages/app/src/sidebar-nav/footer-bar-layout.ts`
 * (`arrangeBarItems`)。ここは項目と表示名だけを持つ(登録順が iPhone 幅の既定順になる)。
 * メールUI・共有プロジェクトは Topos で使うため Paseo の下部バーへは登録しない
 * (2026-12-15 ユーザー決定。中身のコードとデータは残すので、ここにも項目として残す)。
 *
 * 「ユーザー判断」は確認箱の中から出して下部バーに並べる。確認箱そのものは
 * 下部バーの「バグ報告」から開く(中では バグ報告・通知・優先順位 の3枚タブ)。
 *
 * 第3版(2026-10-26 ユーザー指示): 「子スレ完了」の下部バー項目・確認箱のタブ・バッジを撤去した。
 * 完了報告は完了箱C(スレ)へ一本化しており、確認箱で個別に確認する面を持たない
 * (`.claude-memory/project_sidebar_improvement_20261021.md`)。
 *
 * 並びはホストが `addSidebarFooterItem` の**登録順**で決める(`sidebarFooterItems` の保存設定が
 * 空のときの既定)。保存設定が入っている場合はホストの設定が優先される(プラグインからは触らない)。
 * ただし PC 幅はホストが固定順で出すため、保存設定に左右されない。
 */

/** 本プラグインの footer 項目。並びは登録順(= 保存設定が空のときの既定順)。 */
export const FOOTER_TABS = [
  { id: "judgment", title: "ユーザー判断" },
  { id: "bugs", title: "バグ報告" },
  { id: "sidebar-threads", title: "スレ一覧" },
  { id: "sidebar-concepts", title: "構想一覧" },
  { id: "sidebar-projects", title: "共有プロジェクト" },
  { id: "mail", title: "メールUI" },
  // 2026-11-12 PC 幅だけの下部バー(左から スレ一覧・確認箱・通知・指示一覧・バグ報告・三点リーダ)。
  // 並び・出し分けはホスト `sidebar-nav/footer-bar-layout.ts` が決める(iPhone 幅には出さない)ので、
  // iPhone 幅の既定順(上の6項目の登録順)を変えないよう、登録は末尾に足す。
  { id: "notifications", title: "通知" },
  { id: "instructions", title: "指示一覧" },
  { id: "menu", title: "メニュー(設定)" },
] as const;

export type FooterTabId = (typeof FOOTER_TABS)[number]["id"];

/** footer 項目の表示名。登録タイトルと読み上げで同じ文字列を使う(SSOT は `FOOTER_TABS`)。 */
export function footerTitle(id: FooterTabId): string {
  const tab = FOOTER_TABS.find((t) => t.id === id);
  return tab ? tab.title : id;
}

/** 下部バーの「ユーザー判断」から開く画面の id。 */
export const BOX_TAB_SCREEN_ID = "box-tab";

/** 確認箱のタブのうち、下部バーへ移したもの(= 確認箱の中には出さない)。 */
const MOVED_TAB_IDS = new Set<string>(["items"]);

/**
 * 確認箱の中に出すタブの並び。下部バーへ移した「ユーザー判断」は常に外す
 * (PC も iPhone も同じ3枚)。
 */
export function confirmBoxTabs<T extends { id: string }>(all: readonly T[]): readonly T[] {
  return all.filter((t) => !MOVED_TAB_IDS.has(t.id));
}

/**
 * 確認箱の「バグ報告」タブのバッジ=**まだ終わっていない**報告の数(定義は
 * `shared/feedback.ts` の `countOpenReports`)。
 * 通知の未読は下部バーに出さない(箱の中の通知タブにバッジが出る)。
 */
export function bugBadgeCount(counts: { bugs?: number; [key: string]: unknown }): number {
  return counts.bugs ?? 0;
}

/**
 * 下部バー「ユーザー判断」のバッジ文字 = **確認箱の未回答の合計**だけ(例 `15`)。
 * 2026-10-30 ユーザー「バッジはトータル数でよいのでは。確認箱のなかには表示してもいいかもね」:
 * 以前の `1/15`(窓口Aがいま出せる数/総数)をやめ、内訳は確認箱の中の1行(`judgmentBreakdownLabel`)に移した。
 * 数字は判断窓口の Python が数えた `total` をそのまま渡す(ここでは判定しない)。
 * - 総数が不明(null/undefined)のとき: 従来どおり窓口Aが出せる数だけ(0・不明なら出さない)。
 * - 0 件なら出さない。99 で頭打ち(`99+`)。「数えられない(!)」は呼び出し側が先に処理する。
 */
export function judgmentBadgeLabel(
  presentable: number | undefined,
  total: number | null | undefined,
): string | null {
  const cap = (v: number) => (v > 99 ? "99+" : String(v));
  if (total === null || total === undefined) {
    const n = presentable ?? 0;
    return n > 0 ? cap(n) : null;
  }
  return total > 0 ? cap(total) : null;
}

/**
 * サイドバーのチップ「判断待ち N」の数。下部バーのバッジと同じ数(確認箱の未回答の合計 `total`)を出す
 * (2026-10-30 ユーザーが 1/15 の食い違いを指摘。チップは判断待ちのスレ行を数えており、バッジと1件ずれていた)。
 * 総数が取れていないとき(null/undefined)だけ従来の行数に戻す。
 */
export function chipJudgmentCount(rowCount: number, total: number | null | undefined): number {
  return total === null || total === undefined ? rowCount : total;
}

/**
 * 確認箱の中の内訳1行「いま聞ける N・裏方が書き直し中 N・残り N」。
 * 残り = 合計 − いま聞ける − 裏方が書き直し中(負にならない)。総数が分からなければ null(出さない)。
 * 裏方の件数が分からない(古い Python)ときは、その項目だけ省く。
 */
export function judgmentBreakdownLabel(
  presentable: number | null | undefined,
  consulting: number | null | undefined,
  total: number | null | undefined,
): string | null {
  if (total === null || total === undefined || total <= 0) return null;
  // 窓口Aが数えられていない(null)ときは 0 と偽らず「?」と出す(出口レビュー 指摘2)
  const rest = Math.max(0, total - (presentable ?? 0) - (consulting ?? 0));
  const parts = [`いま聞ける ${presentable ?? "?"}`];
  if (consulting !== null && consulting !== undefined) parts.push(`裏方が書き直し中 ${consulting}`);
  parts.push(`残り ${rest}`);
  return parts.join("・");
}

/** PC幅の下限(ホストの compact 境界と同じ720px。`packages/app/src/styles/unistyles.ts` の md)。 */
export const WIDE_MIN_WIDTH = 720;
/**
 * PC幅とみなす高さの下限。横倒しにした iPhone(例 932×430)は幅だけ見ると PC 幅になるが、
 * 一覧とチャットを横に並べるのは高さのある画面だけにする。
 * プラグインにはタッチ端末かどうかが届かないため、判定材料は幅と高さだけ。
 */
export const WIDE_MIN_HEIGHT = 480;

/**
 * 描画先が PC 幅か(一覧とチャットを横に並べるか)。高さが取れない呼び出しでは幅だけで判定する。
 * `compact` はホストの `layout.compact`(幅<720)。
 * 下部バーの出し分けはホスト `arrangeBarItems` が決め(上の冒頭参照)、確認箱のタブは幅で出し分け
 * ない(PC も iPhone も同じ3枚)。この判定は**画面の並べ方にだけ**使う。
 */
export function isWideLayout(width: number, height: number | undefined, compact = false): boolean {
  if (compact) return false;
  return width >= WIDE_MIN_WIDTH && (height === undefined || height >= WIDE_MIN_HEIGHT);
}

/**
 * 確認箱のタブを選んだときの動き。優先順位はパネルの開き口(`hasPriorityOpener`)があれば、箱の中で
 * 切り替えずワークスペースのパネルとして開く(PC=右カラム・狭い画面=全画面。2026-11-02 ユーザー指示)。
 * それ以外のタブ・開き口が無い画面(全画面の確認箱)は、これまでどおり箱の中で切り替える。
 */
export function tabSelectAction(id: string, hasPriorityOpener: boolean): "open-panel" | "switch" {
  return id === "priority" && hasPriorityOpener ? "open-panel" : "switch";
}
