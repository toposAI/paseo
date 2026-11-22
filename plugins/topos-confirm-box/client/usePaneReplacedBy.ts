/**
 * 開いているカードが一覧から消えた(=hide された)とき、その代わりを作ったカードを一覧から引く。
 *
 * 「隠したカードはチャット欄ごと画面に出さない」の後半(2026-11-22)。一覧(`items`)は
 * 隠したカードを持たないので、消えたカードを開いたままなら閉じ、代わりがあればそこへ移す。
 * 札は台帳の `reissued_from`(同じ key で作り直した時)と、key の接頭辞
 * (`<旧key>-<新id先頭8桁>`。2026-11-21 の 154abc→579d のような作り直し)で見る。
 */
import { useMemo } from "react";

export function findReplacement(
  items: readonly { id: string; key?: string | null }[],
  old: { id: string; key?: string | null } | null,
): { id: string; key?: string | null } | null {
  if (!old) return null;
  return (
    items.find(
      (v) => v.id !== old.id && (v as { reissued_from?: string }).reissued_from === old.id,
    ) ??
    // 同じ id を持つ作り直しは一覧には1件しか残らない(追記専用の箱を畳む時点で後勝ち)。
    // それでも key が同じなら「同じ話題の作り直し」として代わりにする。
    items.find((v) => v.id !== old.id && !!v.key && v.key === old.key) ??
    items.find(
      (v) =>
        v.id !== old.id &&
        !!old.key &&
        !!v.key &&
        v.key.length > old.key.length &&
        v.key.startsWith(`${old.key}-`),
    ) ??
    null
  );
}

/** 開いているカードが一覧から消えたとき、代わりのカードの id(無ければ null)。 */
export function usePaneReplacedBy(
  items: readonly { id: string; key?: string | null }[] | undefined,
  cardId: string | null,
  goneKey: string | null,
): string | null {
  return useMemo(() => {
    if (!cardId || !items) return null;
    const hit = findReplacement(items, { id: cardId, key: goneKey });
    return hit?.id ?? null;
  }, [items, cardId, goneKey]);
}
