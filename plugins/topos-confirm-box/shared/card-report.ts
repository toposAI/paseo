/**
 * カードと報告(「報告」タブの1行)の結び付け。
 *
 * 投函側はカードに `report_url`(判断のもとになった報告書の公開URL)を載せる。カードの背景
 * (本文の余白)を押すと、その報告の全文を開く(2026-11-08 ユーザー原文「確認箱の背景押したら
 * この報告をひらけばいいのでは？」)。
 *
 * 同じ報告書は「報告」タブの一覧にも並ぶ。**完了したカードの報告は既定の一覧に出さない**
 * (消さない。「完了も表示」で開ける)。結び付けは公開URLの完全一致で行う
 * (`report_file_url.url_for()` が作った URL を投函側がそのまま渡しているため)。
 */

/** カードの背景押下で開ける報告のURL。無い/空なら開けない(押しても何も起きない)。 */
export function reportUrlOf(item: { reportUrl?: string | null }): string {
  const url = typeof item.reportUrl === "string" ? item.reportUrl.trim() : "";
  return /^https:\/\//i.test(url) ? url : "";
}

/** 報告一覧から、カードが指す報告をURLで引く。見つからなければ undefined。 */
export function findReportByUrl<T extends { url: string }>(
  rows: readonly T[],
  url: string,
): T | undefined {
  const target = url.trim();
  if (!target) return undefined;
  return rows.find((r) => r.url === target);
}

/** 完了したカードが指す報告のURL(既定の一覧から外す目印)。 */
export function completedReportUrls(
  items: readonly { state?: string; reportUrl?: string | null }[],
): Set<string> {
  const out = new Set<string>();
  for (const item of items) {
    if (item.state !== "approved") continue;
    const url = reportUrlOf(item);
    if (url) out.add(url);
  }
  return out;
}

/**
 * 「報告」タブの既定の一覧に出すか。
 * - 完了したカードの報告は既定では出さない(開けば見える)。
 * - 既読も既定では出さない(従来どおり「既読も表示」で開ける)。
 */
export function isReportVisible(
  row: { unread: boolean; completed: boolean },
  opts: { showRead: boolean; showCompleted: boolean },
): boolean {
  if (row.completed && !opts.showCompleted) return false;
  return opts.showRead || row.unread;
}
