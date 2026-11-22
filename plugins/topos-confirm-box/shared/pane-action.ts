/**
 * チャット欄を開いているカードが一覧から消えた時、画面がどうするかを決める(2026-11-22 出口レビュー指摘8)。
 *
 * ユーザー「隠したカードのチャット欄が残る」(2026-11-22)。判定の軸は**箱の答え(`hidden`)だけ**にする:
 * 一覧から消えただけは、初回読み込み中・一覧の遅れ・別の絞り込みのどれでも起きるので、それだけで閉じると
 * 取り下げていないカードの欄を勝手に閉じてしまう(同 指摘1)。
 *
 * - `hidden` が真で代わり(`replacedBy`)があれば、代わりへ開き直す
 * - `hidden` が真で代わりが無ければ、欄を閉じる
 * - `hidden` が無い・偽なら、開いたまま何もしない
 */
export type PaneAction = { kind: "open"; id: string } | { kind: "close" } | { kind: "keep" };

export function paneAction(answer: { hidden?: boolean; replacedBy?: string }): PaneAction {
  if (answer.hidden !== true) return { kind: "keep" };
  return answer.replacedBy ? { kind: "open", id: answer.replacedBy } : { kind: "close" };
}
