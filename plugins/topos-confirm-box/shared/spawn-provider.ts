/**
 * サイドバー下端「子スレの起動先」(使用量の表示の真上)の**表示の決まり**(純粋な関数だけ)。
 *
 * いま子スレをどこで立てるかは Python(`scripts/child_provider_mode.py show --json`)が、spawn_child.sh と
 * 同じ関数・同じ環境変数で決める。ここが持つのは表示の規則だけ: 1行の文言・候補の行・従量の確認・
 * 切り替えた結果の文・読めないときの扱い。app 側(サイドバー)はこの結果の文字列をそのまま描く。
 */
import type { SpawnProviderCandidateOut, SpawnProviderNowOut } from "./contract.js";

/** 表示名の無い候補の呼び名。 */
function candidateName(row: { name: string; label: string }): string {
  return row.label || row.name;
}

/** 「Claude(Sonnet 5.5)」の形。 */
export function spawnProviderLabel(row: { name: string; label: string; detail: string }): string {
  return row.detail ? `${candidateName(row)}(${row.detail})` : candidateName(row);
}

/**
 * 1行目の文言。python が決めた文字列(`子スレ: Claude(Sonnet 5.5)`)を土台に、週枠などで既定が
 * 飛ばされている・いまは起動できない、の理由を添える。読めなければ「読めない」と出す(黙って消さない)。
 */
export function spawnProviderLine(providerLine: string, now: SpawnProviderNowOut | null): string {
  let line = providerLine || "子スレ: 読めない";
  if (now?.fallback) line += ` ※既定が飛ばされ代わりの先(${now.reason || "理由不明"})`;
  else if (now?.allowed === false) line += ` ※いまは起動できない(${now.reason || "理由不明"})`;
  return line;
}

/** 2行目(画面系の依頼が別の先で立つときだけ)。無ければ null。 */
export function spawnProviderUiLine(uiLine: string | null): string | null {
  return uiLine ? `画面系: ${uiLine}` : null;
}

/**
 * 選んだ候補が従量課金なら、切り替える前に一度確かめる。
 * `armed` は画面が「一度押した候補」。同じ候補をもう一度押したときだけ true。
 */
export function spawnProviderNeedsConfirm(
  candidates: readonly SpawnProviderCandidateOut[],
  name: string,
  armed: string | null,
): boolean {
  const metered = candidates.some((c) => c.name === name && c.metered);
  return metered && armed !== name;
}

/** 候補の行の文。いまの先に ✓、従量に「従量」を付ける。 */
export function spawnProviderOptionText(
  row: { name: string; label: string; detail: string; metered: boolean },
  current: boolean,
): string {
  const marks = [current ? "✓" : "", row.metered ? "従量" : ""].filter(Boolean);
  const head = marks.length ? `${candidateName(row)}  ${marks.join("・")}` : candidateName(row);
  // 説明は次の行へ送る(長いモデル名が名前の途中で折れないように)。
  return row.detail ? `${head}\n${row.detail}` : head;
}
