/**
 * 一覧 RPC(`topos.confirmbox.list`)の直近の応答を持つ(画面をまたいで共有する)。
 * 開き直したとき(確認箱・通知・タブ切替)は、この前回表示を先に出して、裏で取り直して差し替える。
 * 古い表示を出すだけで、件数・並び・中身の決め方は変えない(取り直しが済めばサーバーの答えに置き換わる)。
 */
import type { ConfirmBoxListOutput } from "../shared/contract.js";

let last: ConfirmBoxListOutput | null = null;

export function getCachedList(): ConfirmBoxListOutput | null {
  return last;
}

export function setCachedList(next: ConfirmBoxListOutput): void {
  last = next;
}
