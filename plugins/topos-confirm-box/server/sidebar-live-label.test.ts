import assert from "node:assert/strict";
import { test } from "node:test";
import type { SidebarNote } from "../shared/notes.js";
import { buildUpperRows, countStatusLabels } from "../shared/sidebar-rows.js";
import { applyOpenCards, applyStateDots, dropStoppedDoneHeadings } from "./agent-state-dots.js";
import { normalizeChildThreads } from "./child-threads.js";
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
