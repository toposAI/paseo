/**
 * 下部バー(確認箱プラグインの項目)の並びと出し分け。
 *
 * 保存された並び・表示設定(`sidebarFooterItems`)は端末ごとのブラウザ保存なので、PC のブラウザごとに
 * 状態がずれうる。下部バーは利用者が決めた並びを固定で出す(2026-12-19 ユーザー指示):
 *   PC幅    : スレ一覧 → 確認箱(judgment) → 通知 → 指示一覧 → バグ報告 → 構想一覧 → 三点リーダ(設定)
 *   iPhone幅: 確認箱 → バグ報告 → 構想一覧 → 通知 → 指示一覧 → 三点リーダ(6個が上限。スレ一覧は出さない)
 * 三点リーダは常に右端。iPhone 幅は保存設定で非表示にした項目を出さない(三点リーダは設定の入口なので常に出す)。
 * メールUI・共有プロジェクトは Topos で使うため Paseo の下部バーには両幅とも出さない
 * (2026-12-15 ユーザー決定)。
 */
export const DESKTOP_BAR_ORDER = [
  "sidebar-threads",
  "judgment",
  "notifications",
  "instructions",
  "bugs",
  "sidebar-concepts",
  "menu",
] as const;

export const COMPACT_BAR_ORDER = [
  "judgment",
  "bugs",
  "sidebar-concepts",
  "notifications",
  "instructions",
  "menu",
] as const;

interface BarCandidate {
  kind: string;
  visible: boolean;
  group?: { contributionId?: string };
}

export function arrangeBarItems<T extends BarCandidate>(
  items: readonly T[],
  compact: boolean,
): T[] {
  const byId = new Map(items.map((item) => [item.group?.contributionId ?? "", item] as const));
  const order: readonly string[] = compact ? COMPACT_BAR_ORDER : DESKTOP_BAR_ORDER;
  return order.flatMap((id) => {
    const item = byId.get(id);
    if (!item) return [];
    return compact && !item.visible && id !== "menu" ? [] : [item];
  });
}

/** 三点リーダが下部バーにあれば設定はその中なので、ホストの歯車は出さない(三点リーダを右端にする)。 */
export function barHasMenu(items: readonly BarCandidate[]): boolean {
  return items.some((item) => item.group?.contributionId === "menu");
}
