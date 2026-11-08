/**
 * 一覧上部の「UI変更 / それ以外 / すべて」の切替(2026-11-09 ユーザー指示「上部のソートでUI変更と
 * それ以外で分けられるように」)。純関数だけ(画面からも試験からも使う)。
 *
 * 「UI変更」= 画面確認のカード(group が `ui-final-check`、または件名が「UIの最終チェック」で始まる、
 * または `isUiFinalCheck` を満たす)。機械で振り分け、人手の分類は要らない。
 */
import { UFC_GROUP, UFC_SUBJECT_PREFIX, isUiFinalCheck } from "./ui-final-check.js";

export const UI_SCOPES = ["ui", "other", "all"] as const;
export type UiScope = (typeof UI_SCOPES)[number];

export const DEFAULT_UI_SCOPE: UiScope = "all";

export const UI_SCOPE_LABELS: Record<UiScope, string> = {
  ui: "UI変更",
  other: "それ以外",
  all: "すべて",
};

/** 保存先のキー(localStorage)。 */
export const UI_SCOPE_STORAGE_KEY = "topos-confirm-box.uiScope";

interface ScopeItem {
  subject: string;
  group: string | null;
  options: readonly { id: string }[];
}

/** 画面確認(UI変更)のカードか。 */
export function isUiChangeCard(item: ScopeItem): boolean {
  return (
    isUiFinalCheck(item) || item.group === UFC_GROUP || item.subject.startsWith(UFC_SUBJECT_PREFIX)
  );
}

/** 切替に合う行だけ残す(順序は保つ)。 */
export function filterByScope<T extends ScopeItem>(items: readonly T[], scope: UiScope): T[] {
  if (scope === "all") return [...items];
  return items.filter((i) => isUiChangeCard(i) === (scope === "ui"));
}

/** 各ボタンに出す件数。 */
export function scopeCounts(items: readonly ScopeItem[]): Record<UiScope, number> {
  const ui = items.filter(isUiChangeCard).length;
  return { ui, other: items.length - ui, all: items.length };
}

/** 保存値・外から来た値を安全に切替へ寄せる(未知の値は「すべて」)。 */
export function normalizeUiScope(value: unknown): UiScope {
  return UI_SCOPES.includes(value as UiScope) ? (value as UiScope) : DEFAULT_UI_SCOPE;
}

/** localStorage から読む。無い環境・例外でも既定へ落ちる。 */
export function loadStoredUiScope(storage: Pick<Storage, "getItem"> | undefined): UiScope {
  try {
    return normalizeUiScope(storage?.getItem(UI_SCOPE_STORAGE_KEY));
  } catch {
    return DEFAULT_UI_SCOPE;
  }
}

/** 保存する。保存できなくても切替は効くので失敗は握る。 */
export function saveStoredUiScope(
  storage: Pick<Storage, "setItem"> | undefined,
  scope: UiScope,
): boolean {
  try {
    if (!storage) return false;
    storage.setItem(UI_SCOPE_STORAGE_KEY, scope);
    return true;
  } catch {
    return false;
  }
}
