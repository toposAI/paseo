/**
 * 「隠す」(取り下げ)の畳み方。**プラグインの
 * `plugins/topos-confirm-box/server/box.ts` `foldBoxEventsInto` と同じ規則**
 * (片方だけ変えると、画面によって見えるカードが変わる)。
 *
 * `{"t":"hide","id"}` で隠し、`{"t":"unhide","id"}` で戻す。追記順で後勝ち。
 * item 行は書き換えず、item より先に来た hide も効く。
 *
 * 戻り値は、隠し/戻しのイベントとして畳み込んだかどうか。
 */
export function applyHideEvent(hidden: Set<string>, e: Record<string, unknown>): boolean {
  if (typeof e.id !== "string") return false;
  if (e.t === "hide" && e.id) {
    hidden.add(e.id);
    return true;
  }
  if (e.t === "unhide") {
    hidden.delete(e.id);
    return true;
  }
  return false;
}
