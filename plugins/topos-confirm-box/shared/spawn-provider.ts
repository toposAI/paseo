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
 * 1グループ行目「子スレ+サブエージェント: …」。python の1行目(`子スレ: …`)の接頭辞を置き換え、
 * サブエージェントの文(subagent_line)を後ろへ足す。サブエージェント側が読めないときも行は出す。
 */
export function spawnProviderGroupLine(providerLine: string, subagentLine: string | null): string {
  const rest = (providerLine || "子スレ: 読めない").replace(/^子スレ:\s*/, "");
  const tail = subagentLine ? ` / ${subagentLine}` : "";
  return `子スレ+サブエージェント: ${rest}${tail}`;
}

/** 2グループ行目。新の Python は値ごとに名前を付ける(「出口レビュー … / 日時点検 …」)ため
 * そのまま出す。旧の Python(名前なし)には従来どおり前置する(版ずれの間も二重・欠落にしない、
 * 2026-12-17 ui-faaa04d3e2、出口レビュー指摘2への対処)。無ければ null。 */
export function spawnProviderReviewLine(reviewLine: string | null): string | null {
  if (!reviewLine) return null;
  return reviewLine.startsWith("出口レビュー")
    ? reviewLine
    : `出口レビュー+日時点検: ${reviewLine}`;
}

/** 日時点検の切替候補の行(従量の確認は無い。出口レビューは安全網で Opus 固定のため候補にしない)。 */
export function spawnProviderReviewCandidates(
  raw:
    | readonly { name?: string; label?: string; detail?: string; current?: boolean }[]
    | null
    | undefined,
): { name: string; label: string; detail: string; current: boolean; option_text: string }[] {
  return (raw ?? []).map((c) => {
    const row = {
      name: c.name ?? "",
      label: c.label ?? c.name ?? "",
      detail: c.detail ?? "",
      metered: false,
      current: Boolean(c.current),
    };
    return {
      name: row.name,
      label: row.label,
      detail: row.detail,
      current: row.current,
      option_text: spawnProviderOptionText(row, row.current),
    };
  });
}

/** 出口レビュー/日時点検の課金モード(Batch かサブスクか)。 */
export type SpawnProviderBillingMode = "batch" | "subscription";

/**
 * 課金切替の候補2つ(サブスク=定額 / Batch=一括処理)。いまの側に current(✓)を付ける。
 * 読めないとき(current=null)はどちらにも ✓ を付けない(嘘の印を付けない)。
 * Batch は従量のため metered=true(画面は2度押しで確かめる)。
 */
export function spawnProviderBillingCandidates(
  current: SpawnProviderBillingMode | null | undefined,
): {
  name: SpawnProviderBillingMode;
  label: string;
  detail: string;
  metered: boolean;
  current: boolean;
  option_text: string;
}[] {
  const defs: {
    name: SpawnProviderBillingMode;
    label: string;
    detail: string;
    metered: boolean;
  }[] = [
    { name: "subscription", label: "サブスク（定額）", detail: "従量にしない", metered: false },
    { name: "batch", label: "Batch（一括処理）", detail: "期限つき(既定7日)", metered: true },
  ];
  return defs.map((d) => {
    const row = { ...d, current: current === d.name };
    return {
      name: row.name,
      label: row.label,
      detail: row.detail,
      metered: row.metered,
      current: row.current,
      option_text: spawnProviderOptionText(row, row.current),
    };
  });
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
