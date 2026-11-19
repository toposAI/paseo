/** 「完了」ボタンの文言。コメントが1件以上あるときだけ、押すと送られることを文言で示す(2026-11-20 ユーザー決定)。 */
export const IMAGE_COMMENT_SENT_NOTE = "送りました(返事は付きません)";

export function doneLabel(commentCount: number, mark = ""): string {
  return commentCount > 0 ? `${mark}完了(コメントを送る)` : `${mark}完了`;
}
