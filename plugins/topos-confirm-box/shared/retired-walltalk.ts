/**
 * 引退の印(`W<N>.retired`)の**判定規則だけ**を持つ(2026-11-22 束ねJ-1)。
 *
 * なぜ規則と読み取りを分けるか(出口レビュー3巡目 指摘2):
 * この画面(client bundle)は Node の `fs` を読めない。Paseo は client bundle を esbuild の
 * `platform: "neutral"` で組み、`node:*` は解決できずビルドが落ちる(実測: この形で
 * `Could not resolve "node:fs"` が3件出て、確認箱の client 全体が組めなくなった)。
 * だから印の**読み取りはサーバ側**(`server/walltalk-retired.ts`・Node で動く)に置き、
 * ここには「読んだ値から引退かを決める規則」だけを置く。規則の正本は Python の
 * `antigravity/utils/walltalk_retirement.py`(同じ入力に同じ答えを返すことを両方の試験で固定する)。
 *
 * 2026-11-22 出口レビュー3巡目 指摘1: 免除は**スレ単位**。印に書いた本人は、引き継ぎで後継が登録されて
 * 生きていても引退扱いのまま(ユーザーが引退させた当てのスレ)。免除するのは「問い合わせたスレ ≠ 印の相手」
 * かつ「問い合わせたスレ = 今の登録」かつ「今の登録が生きていると分かる」ときだけ。
 */

/** 印の置き場と Paseo の記録から読んだ値(サーバが埋める)。 */
export interface MarkerFacts {
  /** 印 `W<N>.retired` があるか。 */
  marker: boolean;
  /** 印に書かれた `agent:` の値(無ければ null)。 */
  markerAgent: string | null;
  /** 今の登録(`W<N>.id`)の値(無ければ null)。 */
  registeredId: string | null;
  /** 問い合わせたスレ自身の記録: アーカイブ済み=true / 生きている=false / 読めない=null。 */
  archived: boolean | null;
}

const HEX_ID = /^[0-9a-f][0-9a-f-]{5,35}$/;

const norm = (v: string | null | undefined): string => (v ?? "").trim().toLowerCase();

/** 同じスレか(全体一致、または36文字の登録に対する7文字以上の短縮一致)。 */
export function sameAgent(a: string | null, b: string | null): boolean {
  const x = norm(a);
  const y = norm(b);
  if (!x || !y) return false;
  if (x === y) return true;
  return (
    (x.length === 36 && y.length >= 7 && x.startsWith(y)) ||
    (y.length === 36 && x.length >= 7 && y.startsWith(x))
  );
}

/**
 * `agentId` が引退した壁打ちか。`key` が null(= 壁打ちとして登録されていない)なら false。
 * Python の `is_retired_target` と同じ順で決める(fail-open: 事実が欠けていれば止めない。
 * ただし印があって相手が分からないときは止める=「印がある限り止める」)。
 */
export function isRetiredFromFacts(
  agentId: string,
  key: string | null,
  facts: MarkerFacts,
): boolean {
  if (!key || !HEX_ID.test(norm(agentId))) return false;
  if (facts.marker) {
    const m = norm(facts.markerAgent) || null;
    // 印に書いた本人は、後継が生きていても止める(3巡目 指摘1)
    if (m === null || sameAgent(m, agentId)) return true;
    // 印の相手≠問い合わせたスレ。今の登録(後継)なら、生きていると分かれば止めない。
    if (sameAgent(facts.registeredId, agentId)) return facts.archived !== false;
    // どちらでもない(引き継ぎで引けなくなった元の相手など)は、そのスレ自身の記録で決める
    return facts.archived === true;
  }
  // 印が無い(または引き継ぎ後の後継)→ アーカイブ済みと分かれば止める
  return facts.archived === true;
}
