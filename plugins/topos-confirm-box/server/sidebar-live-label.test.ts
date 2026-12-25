import assert from "node:assert/strict";
import { test } from "node:test";
import type { ConfirmBoxItem } from "../shared/contract.js";
import type { SidebarNote } from "../shared/notes.js";
import { buildUpperRows, countStatusLabels } from "../shared/sidebar-rows.js";
import {
  applyOpenCards,
  applyStateDots,
  cardReadOf,
  dropStoppedDoneHeadings,
  liveStatusById,
} from "./agent-state-dots.js";
import { normalizeChildThreads } from "./child-threads.js";
import { afterTimeout, withTimeout } from "./collect-timeout.js";
import { findMismatches } from "./sidebar-mismatch.js";

type Status = "実装中" | "ユーザー判断待ち" | "完了";
const note = (status: string): SidebarNote => ({
  path: "/v/a.md",
  kind: "implementation",
  status: status as SidebarNote["status"],
  title: "ノート",
  conclusion: "",
  threadId: "a",
  threadCandidates: [],
  conceptLinks: [],
  zone: "active",
  updatedAt: 1,
});

// [実際の状態(点), 登録簿, 期待する札(null=行を出さない)]
const CASES = [
  ["running", "実装中", "実装中"],
  ["running", "ユーザー判断待ち", "実装中"],
  ["running", "完了", "実装中"],
  ["done", "実装中", "待機中"],
  ["attention", "実装中", "待機中"],
  ["failed", "実装中", "待機中"],
  ["done", "ユーザー判断待ち", "待機中"],
  ["done", "完了", null],
  // 状態が取れない行は変えない
  [null, "実装中", "実装中"],
  [null, "ユーザー判断待ち", "判断待ち"],
  [null, "完了", null],
] as const;

for (const [dot, status, want] of CASES) {
  for (const withNote of [false, true]) {
    test(`点=${dot} 登録簿=${status} ノート=${withNote}`, () => {
      const notes = new Map<string, SidebarNote>();
      const noteStatus = status === "ユーザー判断待ち" ? "判断待ち" : status;
      if (withNote) notes.set("a", note(noteStatus));
      const rows = buildUpperRows(
        [{ agentId: "a", title: "a", status: status as Status, stateDot: dot }],
        notes,
      );
      assert.equal(rows[0]?.statusLabel ?? null, want);
    });
  }
}

test("止まっていて未回答カードがあれば判断待ち。動いていれば実装中。件数も札と一致", () => {
  const rows = buildUpperRows(
    [
      {
        agentId: "a",
        title: "a",
        status: "実装中" as const,
        stateDot: "done" as const,
        hasOpenCard: true,
      },
      {
        agentId: "b",
        title: "b",
        status: "実装中" as const,
        stateDot: "running" as const,
        hasOpenCard: true,
      },
    ],
    new Map(),
  );
  assert.deepEqual(
    rows.map((r) => r.statusLabel),
    ["判断待ち", "実装中"],
  );
  const c = countStatusLabels(rows);
  assert.deepEqual([c.judgment, c.running, c.idle], [1, 1, 0]);
});

test("止まった完了は未回答カードがあっても隠す(今の決まり)", () => {
  const t = {
    agentId: "a",
    title: "a",
    status: "完了" as const,
    stateDot: "done" as const,
    hasOpenCard: true,
  };
  assert.equal(buildUpperRows([t], new Map()).length, 0);
});

test("未回答カードは threadRef(投函元)でも行に付く。決定済みは付けない", () => {
  const rows = normalizeChildThreads({
    threads: [
      { agent_id: "a", status: "実装中" },
      { agent_id: "b", status: "実装中" },
    ],
  });
  const card = (id: string, state: string) =>
    ({
      id,
      kind: "permit",
      state,
      threadRef: { kind: "paseo_agent", id },
    }) as unknown as Parameters<typeof applyOpenCards>[1][number];
  const out = applyOpenCards(rows, [card("a", "new"), card("b", "approved")]);
  assert.deepEqual(out.map((t) => [t.agentId, t.hasOpenCard === true]).sort(), [
    ["a", true],
    ["b", false],
  ]);
});

test("登録簿の古い機械状態は実際の値で上書きする", () => {
  const rows = normalizeChildThreads({
    threads: [{ agent_id: "a", status: "実装中", machine_state: "closed" }],
  });
  const [t] = applyStateDots(
    rows,
    new Map([["a", "running" as const]]),
    new Map([["a", "running"]]),
  );
  assert.equal(buildUpperRows([t], new Map())[0].statusLabel, "実装中");
});

test("完了した見出しの親は、動いているときだけ残る", () => {
  const raw = {
    threads: [
      { agent_id: "p", status: "完了" },
      { agent_id: "c", status: "実装中", parent_agent_id: "p" },
    ],
  };
  const rows = normalizeChildThreads(raw, [], new Set(), new Set(), true);
  const ids = (dot: "running" | "done") =>
    dropStoppedDoneHeadings(applyStateDots(rows, new Map([["p", dot]]))).map((t) => t.agentId);
  assert.ok(ids("running").includes("p"));
  assert.ok(!ids("done").includes("p"));
});

test("突き合わせ: 食い違いと出ていない動作中の行を数える", () => {
  const r = findMismatches(
    [
      { statusLabel: "実装中", thread: { agentId: "a", title: "a" } },
      { statusLabel: "実装中", thread: { agentId: "z", title: "z" } },
    ],
    [{ agentId: "b", title: "b" }],
    [
      { id: "a", status: "idle" },
      { id: "b", status: "running" },
    ],
  );
  assert.equal(r.mismatches.length, 2);
  assert.equal(r.unknown, 1);
  assert.equal(r.compared, 1);
});

// ---- 出口レビュー round1 指摘2・4・5(札の不明・同じ優先・閉じた判断待ち) ----

test("カードを読めなかった時の判定: 例外・時間切れ(前回も無い)・Vault 読めず は不明", () => {
  assert.equal(cardReadOf(null, []).unknown, true); // 例外
  assert.equal(cardReadOf({ items: [], known: false, vaultUnreadable: false }, []).unknown, true); // 時間切れ
  assert.equal(cardReadOf({ items: [], known: true, vaultUnreadable: true }, []).unknown, true); // Vault 読めず
});

test("一部のノートだけ読めず(skipped)は不明にしない", () => {
  // skipped は collect 側で sources の ok を偽にするだけ(vaultUnreadable は立たない)
  assert.equal(cardReadOf({ items: [], known: true, vaultUnreadable: false }, []).unknown, false);
});

test("時間切れで前回の一覧を使った(stale)は不明。中身は前回の一覧のまま使う", () => {
  const card = { id: "x", kind: "permit", state: "new" } as never;
  const got = { items: [card], known: true, vaultUnreadable: false, stale: true };
  const r = cardReadOf(got, []);
  assert.equal(r.unknown, true);
  assert.deepEqual(r.items, [card]);
});

test("不明でも、読めた分に当の行の未回答カードがあれば判断待ち", () => {
  const rows = normalizeChildThreads({
    threads: [{ agent_id: "a", status: "実装中" }],
  });
  const [t] = applyOpenCards(
    applyStateDots(rows, new Map([["a", "done" as const]])),
    [
      {
        id: "x",
        kind: "permit",
        state: "new",
        threadRef: { kind: "paseo_agent", id: "a" },
      } as never,
    ],
    true,
  );
  assert.equal(t.hasOpenCard, true);
  assert.equal(buildUpperRows([t], new Map())[0].statusLabel, "判断待ち");
});

test("不明でカードが見つからない: 元の「判断待ち」は残し、「実装中」「待機中」は待機中", () => {
  const rows = normalizeChildThreads({
    threads: [
      { agent_id: "a", status: "ユーザー判断待ち" },
      { agent_id: "b", status: "実装中" },
      { agent_id: "c", status: "完了" },
    ],
  });
  const stopped = applyOpenCards(
    applyStateDots(
      rows,
      new Map([
        ["a", "done" as const],
        ["b", "done" as const],
      ]),
    ),
    [],
    true,
  );
  const label = (id: string) =>
    buildUpperRows(stopped, new Map()).find((r) => r.thread.agentId === id)?.statusLabel;
  assert.equal(label("a"), "判断待ち");
  assert.equal(label("b"), "待機中");
  // 動いていれば不明でも実装中
  const running = applyOpenCards(
    applyStateDots(rows, new Map([["b", "running" as const]])),
    [],
    true,
  );
  assert.equal(
    buildUpperRows(running, new Map()).find((r) => r.thread.agentId === "b")?.statusLabel,
    "実装中",
  );
});

test("閉じた判断待ち: カードが無ければ「終了」、あれば「判断待ち」(点と機械状態は同じ一覧から)", () => {
  const rows = normalizeChildThreads({
    threads: [
      { agent_id: "a", status: "ユーザー判断待ち" },
      { agent_id: "b", status: "ユーザー判断待ち" },
    ],
  });
  // 機械状態 closed は liveStatusById(同じ一覧)から。点は done。
  const live = liveStatusById([
    { id: "a", status: "closed" },
    { id: "b", status: "closed" },
  ]);
  const dotted = applyStateDots(
    rows,
    new Map([
      ["a", "done" as const],
      ["b", "done" as const],
    ]),
    live,
  );
  const withCard = applyOpenCards(dotted, [
    { id: "x", kind: "permit", state: "new", threadRef: { kind: "paseo_agent", id: "b" } } as never,
  ]);
  const out = buildUpperRows(withCard, new Map());
  assert.deepEqual(out.map((r) => [r.thread.agentId, r.statusLabel]).sort(), [
    ["a", "終了"],
    ["b", "判断待ち"],
  ]);
});

/** 時間切れ(仕事が返らない)から、止まった行の札が決まるまでを通す。 */
async function labelAfterTimeout(
  lastGood: { items: ConfirmBoxItem[] } | null,
  registry: "実装中" | "ユーザー判断待ち",
): Promise<string | null> {
  const timedOut = await withTimeout(new Promise<never>(() => {}), 5);
  assert.equal(timedOut, null);
  const fb = afterTimeout(lastGood, () => ({ items: [] as ConfirmBoxItem[] }));
  const card = cardReadOf(
    { items: fb.out.items, known: fb.known, vaultUnreadable: false, stale: fb.stale },
    [],
  );
  const rows = normalizeChildThreads({ threads: [{ agent_id: "a", status: registry }] });
  const dotted = applyStateDots(rows, new Map([["a", "done" as const]]));
  const [t] = applyOpenCards(dotted, card.items, card.unknown);
  return buildUpperRows([t], new Map())[0].statusLabel;
}

const cardOfA = {
  id: "x",
  kind: "permit",
  state: "new",
  threadRef: { kind: "paseo_agent", id: "a" },
} as unknown as ConfirmBoxItem;

test("時間切れ・前回の一覧あり(カードあり): 実装中は判断待ち、元の判断待ちも残る", async () => {
  const lastGood = { items: [cardOfA] };
  assert.equal(await labelAfterTimeout(lastGood, "実装中"), "判断待ち");
  assert.equal(await labelAfterTimeout(lastGood, "ユーザー判断待ち"), "判断待ち");
});

test("時間切れ・前回の一覧あり(当の行のカード無し): 実装中は待機中、元の判断待ちは残る", async () => {
  const lastGood = { items: [] as ConfirmBoxItem[] };
  assert.equal(await labelAfterTimeout(lastGood, "実装中"), "待機中");
  assert.equal(await labelAfterTimeout(lastGood, "ユーザー判断待ち"), "判断待ち");
});

test("時間切れ・前回の一覧なし: 実装中は待機中、元の判断待ちは残る(決めつけない)", async () => {
  assert.equal(await labelAfterTimeout(null, "実装中"), "待機中");
  assert.equal(await labelAfterTimeout(null, "ユーザー判断待ち"), "判断待ち");
});

test("同じ id が2回来たら後ろの一覧が勝つ(点と機械状態を同じ優先で決める)", () => {
  const live = liveStatusById([
    { id: "a", status: "running" },
    { id: "a", status: "closed" },
  ]);
  assert.equal(live.get("a"), "closed");
});
