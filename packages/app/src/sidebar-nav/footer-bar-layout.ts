/**
 * 下部バー(確認箱プラグインの項目)の並びと出し分け。
 *
 * 保存された並び・表示設定(`sidebarFooterItems`)は端末ごとのブラウザ保存なので、PC のブラウザごとに
 * 状態がずれうる。PC 幅の下部バーは利用者が決めた並びを固定で出す(2026-11-12 ユーザー指示):
 *   スレ一覧 → 確認箱(judgment) → 通知 → 指示一覧 → バグ報告 → 三点リーダ(設定・構想ノートが入る)
 * 構想一覧は直接は出さず三点リーダの中の「構想ノート」が入口になる(コードは消さない)。
 * メールUI・共有プロジェクトは Topos で使うため Paseo の下部バーには両幅とも出さない
 * (2026-12-15 ユーザー決定。プラグイン側でも登録しないが、保存設定に残っていても here で外す)。
 * compact(iPhone 幅)は従来のまま: 保存設定に従い、PC 版で足した項目とメール/共有だけ出さない。
 */
export const DESKTOP_BAR_ORDER = [
  "sidebar-threads",
  "judgment",
  "notifications",
  "instructions",
  "bugs",
  "menu",
] as const;

/** PC 版でだけ出す項目(iPhone 幅の下部バーには出さない)。 */
export const DESKTOP_ONLY_BAR_IDS: ReadonlySet<string> = new Set([
  "notifications",
  "instructions",
  "menu",
]);

/** 両幅とも Paseo の下部バーに出さない項目(Topos 側で使う入口。2026-12-15)。 */
export const REMOVED_BAR_IDS: ReadonlySet<string> = new Set(["sidebar-projects", "mail"]);

interface BarCandidate {
  kind: string;
  visible: boolean;
  group?: { contributionId?: string };
}

export function arrangeBarItems<T extends BarCandidate>(
  items: readonly T[],
  compact: boolean,
): T[] {
  if (compact) {
    return items.filter(
      (item) =>
        item.visible &&
        !DESKTOP_ONLY_BAR_IDS.has(item.group?.contributionId ?? "") &&
        !REMOVED_BAR_IDS.has(item.group?.contributionId ?? ""),
    );
  }
  const byId = new Map(items.map((item) => [item.group?.contributionId ?? "", item] as const));
  return DESKTOP_BAR_ORDER.flatMap((id) => {
    const item = byId.get(id);
    return item ? [item] : [];
  });
}
