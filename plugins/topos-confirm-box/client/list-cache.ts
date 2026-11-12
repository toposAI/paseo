/**
 * 一覧 RPC(`topos.confirmbox.list`)の直近の応答を持つ(画面をまたいで共有する)。
 * 開き直したとき(確認箱・通知・タブ切替)は、この前回表示を先に出して、裏で取り直して差し替える。
 * 古い表示を出すだけで、件数・並び・中身の決め方は変えない(取り直しが済めばサーバーの答えに置き換わる)。
 * サーバー(ホスト)ごとに分ける(別のサーバーの一覧を出さない)。ホストが分からない呼び出しは "" の枠。
 */
import type { ConfirmBoxListOutput } from "../shared/contract.js";

const last = new Map<string, ConfirmBoxListOutput>();

export function getCachedList(hostId?: string): ConfirmBoxListOutput | null {
  return last.get(hostId ?? "") ?? null;
}

export function setCachedList(next: ConfirmBoxListOutput, hostId?: string): void {
  last.set(hostId ?? "", next);
}

/** 試験用: 前回表示を全部捨てる。 */
export function clearCachedLists(): void {
  last.clear();
}

/** 前回表示を出している間(取り直しが1度も成功していない間)は、決定・既読などの書き込みを止める。 */
export const STALE_WRITE_NOTICE =
  "最新の一覧を取り直し中です。少し待ってからもう一度押してください";

/** 「すべて既読」の文言。表示外の未読があれば、それも既読になることを添える。 */
export function allReadLabel(hiddenUnread: number): string {
  return hiddenUnread > 0 ? `すべて既読(表示外の未読 ${hiddenUnread}件も含む)` : "すべて既読";
}
