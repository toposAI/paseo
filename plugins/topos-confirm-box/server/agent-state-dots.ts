/**
 * 一覧の**すべての行**(登録簿の行・司令塔の行・未登録の行)へ、左端の点の種類を付ける。
 *
 * なぜサーバーで決めるか: 行の材料のうち `machineState`(登録簿の `status`)だけでは
 * **承認待ちで止まっているスレ**が見つけられない。承認待ちの間 Paseo の `status` は `running` の
 * ままで、止まっていることは `pendingPermissions` と `attentionReason === "permission"` にしか
 * 出ない(`packages/protocol/src/agent-state-bucket.ts`)。その2つは `agents.list()` の実時間の値に
 * しか無いので、一覧を作るこの時点で点まで決め、行には種類(語彙)だけを載せる。
 *
 * 規則:
 * - 一覧に居ないスレ(範囲外・取得できなかった)は **null**(点を出さない)。分からないものを
 *   `done` に倒すと「止まっていない」と読めてしまうため。
 * - アーカイブ済みのスレ(`archivedAt`)は点を出さない(見に行く先が無い。completed の灰点だけ
 *   残すと、行末尾の帯と役割が重なる)。
 * - 判定そのものは `shared/state-dot.ts` の `deriveStateDot`(純正と同じ順序)。ここは写さない。
 */
import type { ChildThread } from "../shared/child-threads.js";
import type { ConfirmBoxItem } from "../shared/contract.js";
import { isJudgmentOpen } from "../shared/judgment-open.js";
import type { StateDotKind } from "../shared/state-dot.js";
import { statusWithDot } from "../shared/state-dot.js";
import { stateDotOf } from "./unregistered-threads.js";
import type { ListedAgentLike } from "./unregistered-threads.js";

const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** スレの id → 点の種類。アーカイブ済み・id の無い要素は入れない(不明=null)。 */
export function stateDotsById(agents: readonly ListedAgentLike[]): Map<string, StateDotKind> {
  const out = new Map<string, StateDotKind>();
  for (const a of agents) {
    const id = str(a.id);
    if (!id || a.archivedAt != null) continue;
    out.set(id, stateDotOf(a));
  }
  return out;
}

/** スレの id → いまの機械状態(点と同じ一覧から)。 */
export function liveStatusById(agents: readonly ListedAgentLike[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const a of agents) {
    const id = str(a.id);
    const status = str(a.status);
    if (id && status && a.archivedAt == null) out.set(id, status);
  }
  return out;
}

/** 行へ点を付ける(判定に無い行は null=不明)。承認待ちの行は帯の語彙も揃える(`statusWithDot`)。 */
export function applyStateDots(
  rows: readonly ChildThread[],
  dots: ReadonlyMap<string, StateDotKind>,
  /** いまの機械状態。登録簿の値は最大240秒遅れるので、取れた行は上書きする。 */
  live: ReadonlyMap<string, string> = new Map(),
): ChildThread[] {
  return rows.map((t) => {
    const next = dots.get(t.agentId) ?? null;
    const status = statusWithDot(t.status, next);
    const machineState = live.get(t.agentId) ?? t.machineState;
    if (t.stateDot === next && t.status === status && t.machineState === machineState) return t;
    return { ...t, stateDot: next, status, machineState };
  });
}

/**
 * サイドバーが札に使う未回答カードの読み方。`got` は `collectCached` の結果(取れなければ null)。
 * - 取得が例外・時間切れで前回の一覧も無い(`known` が偽)→ 不明。読めた分は箱の分だけ。
 * - 時間切れで前回の一覧を使った(`stale`)→ 不明。中身は前回の一覧のまま使う(前回のカードは効く)。
 * - Vault の判断ノートを読めない(`vaultUnreadable`)→ 不明。読めた分(`items`)は使う。
 * - 一部のノートだけ読めない(skipped)は不明にしない(一覧の出所の印だけ残る)。
 */
export function cardReadOf(
  got: {
    items: readonly ConfirmBoxItem[];
    known: boolean;
    vaultUnreadable: boolean;
    stale?: boolean;
  } | null,
  boxItems: readonly ConfirmBoxItem[],
): { items: readonly ConfirmBoxItem[]; unknown: boolean } {
  if (got === null || !got.known) return { items: boxItems, unknown: true };
  return { items: got.items, unknown: got.vaultUnreadable || got.stale === true };
}

/**
 * 未回答の判断カード(承認待ちを含む)があるスレの行に印を付ける。
 * カードが読めない(`unknown`)行には「不明」の印を付ける(札を決めつけない)。
 */
export function applyOpenCards(
  rows: readonly ChildThread[],
  items: readonly ConfirmBoxItem[],
  unknown = false,
): ChildThread[] {
  // 実際のカードは `threadId` が無く `threadRef`(投函元)を持つ。親が投函したカードは親に付く。
  // 印はカードの threadId か投函元の行だけに付く(仕様。親が投函して子が止まった件は確認箱を正とし、子の行には付けない)。
  const ids = new Set(
    items
      .filter(isJudgmentOpen)
      .map(
        (i) => i.threadId ?? (i.threadRef?.kind === "paseo_agent" ? i.threadRef.id : null) ?? "",
      ),
  );
  return rows.map((t) => {
    if (ids.has(t.agentId)) return { ...t, hasOpenCard: true };
    return unknown ? { ...t, cardUnknown: true } : t;
  });
}

/** 完了した見出しの親は、動いている(承認待ちを含む)ときとピン止めのときだけ行に残す。 */
export function dropStoppedDoneHeadings(rows: readonly ChildThread[]): ChildThread[] {
  return rows.filter(
    (t) =>
      !(t.groupingParent && !t.coordinator && !t.pinned && t.status === "完了") ||
      t.stateDot === "running" ||
      t.stateDot === "needs_input",
  );
}
