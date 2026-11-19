/** 「完了」ボタンの文言。コメントが1件以上あるときだけ、押すと送られることを文言で示す(2026-11-20 ユーザー決定)。 */
export function doneLabel(commentCount: number, mark = ""): string {
  return commentCount > 0 ? `${mark}完了(コメントを送る)` : `${mark}完了`;
}
