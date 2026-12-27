/**
 * 確認箱の一覧を「5件ずつ」出すための純関数(2026-12-27 ユーザー指示
 * 「確認箱を5つずつくらいでだして、優先度の高いものから」)。
 * 並び順は呼び出し側(優先度順)で確定済みの配列を前提とし、ここでは件数だけを切る。
 */

/** 1回に出す件数。 */
export const LIST_PAGE_SIZE = 5;

/** limit 件だけ先頭から出す(全件数より多い limit なら全部)。 */
export function pagedSlice<T>(items: readonly T[], limit: number): T[] {
  if (limit >= items.length) return [...items];
  return items.slice(0, Math.max(0, limit));
}

/** まだ見せていない件があるか。 */
export function hasMoreItems(total: number, limit: number): boolean {
  return total > limit;
}

/** 「次へ」を押したときの新しい limit(全件数を超えない)。 */
export function nextLimit(total: number, limit: number, pageSize = LIST_PAGE_SIZE): number {
  return Math.min(total, limit + pageSize);
}

/**
 * 指定位置(index)まで画面に出すための limit。すでに範囲内なら limit のまま、
 * 範囲外なら index を含むページの末尾まで広げる(6件目を選んだら10件まで出す等)。
 * UFC の「次へ」・件数行からの跳躍で、画面に無いカードへ跳んで何も開かない不具合の防止。
 */
export function limitToInclude(index: number, limit: number, pageSize = LIST_PAGE_SIZE): number {
  if (index < 0 || index < limit) return limit;
  const pages = Math.floor(index / pageSize) + 1;
  return Math.max(limit, pages * pageSize);
}

/** 絞り込み・並び順を変えたときに戻す limit(先頭の1ページ分)。 */
export function resetLimit(pageSize = LIST_PAGE_SIZE): number {
  return pageSize;
}
