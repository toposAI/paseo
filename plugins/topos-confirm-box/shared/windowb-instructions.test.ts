import assert from "node:assert/strict";
import test from "node:test";

import { WINDOW_B_JOB_STATE, WINDOW_B_KIND, type WindowBInstructionsOutput } from "./contract.js";
import {
  jobChildStateText,
  jobCountLabel,
  jobCountText,
  jobDoneButtonText,
  jobEmptyText,
  jobStateRank,
  loadStoredSort,
  SORT_MODES,
  SORT_STORAGE_KEY,
  saveStoredSort,
  sortHint,
  sortLabel,
  sortNote,
  visibleJobs,
  visibleRows,
} from "./windowb-instructions.js";

function job(key: string, state: string, count = 1, extra: Record<string, unknown> = {}) {
  return {
    key,
    state,
    stateText: state,
    title: key,
    atText: "11/09 10:00",
    alert: null,
    alertReason: "",
    warn: null,
    assignees: [],
    assigneeText: "(担当未定)",
    count,
    children: [],
    ...extra,
  };
}

function data(jobs: unknown[], extra: Record<string, unknown> = {}) {
  return {
    jobs,
    jobTotal: jobs.length,
    jobsDone: jobs.filter((j) => (j as { state: string }).state === WINDOW_B_JOB_STATE.done).length,
    jobCounts: {
      [WINDOW_B_JOB_STATE.stalled]: jobs.filter(
        (j) => (j as { state: string }).state === WINDOW_B_JOB_STATE.stalled,
      ).length,
      [WINDOW_B_JOB_STATE.waiting]: jobs.filter(
        (j) => (j as { state: string }).state === WINDOW_B_JOB_STATE.waiting,
      ).length,
      [WINDOW_B_JOB_STATE.working]: jobs.filter(
        (j) => (j as { state: string }).state === WINDOW_B_JOB_STATE.working,
      ).length,
    },
    ...extra,
  } as unknown as WindowBInstructionsOutput;
}

test("visibleJobs は既定で済みを隠し、済みだけの表示にも切り替わる(並びは既定=状態順)", () => {
  const d = data([
    job("w", WINDOW_B_JOB_STATE.working),
    job("d", WINDOW_B_JOB_STATE.done),
    job("s", WINDOW_B_JOB_STATE.stalled),
    job("j", WINDOW_B_JOB_STATE.waiting),
  ]);
  assert.deepEqual(
    visibleJobs(d, "active", "status").map((j) => j.key),
    ["s", "j", "w"],
  );
  assert.deepEqual(
    visibleJobs(d, "done", "status").map((j) => j.key),
    ["d"],
  );
});

test("visibleJobs はサーバの並びが崩れていても状態の順に直す", () => {
  const d = data([
    job("w1", WINDOW_B_JOB_STATE.working),
    job("w2", WINDOW_B_JOB_STATE.working),
    job("s", WINDOW_B_JOB_STATE.stalled),
  ]);
  // 同じ状態の中では元の並びを保つ
  assert.deepEqual(
    visibleJobs(d, "active", "status").map((j) => j.key),
    ["s", "w1", "w2"],
  );
});

// ---------------------------------------------------------------- 並び替え(2026-11-23)

function threeJobs() {
  // サーバの並び(状態順)と指示した時刻が食い違う形にして、どちらの規則が効いたか分かるようにする
  return data([
    job("s", WINDOW_B_JOB_STATE.stalled, 1, { at: 300 }),
    job("w", WINDOW_B_JOB_STATE.working, 1, { at: 100 }),
    job("j", WINDOW_B_JOB_STATE.waiting, 1, { at: 200 }),
  ]);
}

test("並びの既定は新しい順(指示した時刻の新しいものが上)", () => {
  const d = threeJobs();
  assert.deepEqual(
    visibleJobs(d, "active").map((j) => j.key),
    ["s", "j", "w"],
  );
  assert.deepEqual(
    visibleJobs(d, "active", "newest").map((j) => j.key),
    ["s", "j", "w"],
  );
});

test("古い順に切り替えると指示した時刻の古いものが上", () => {
  assert.deepEqual(
    visibleJobs(threeJobs(), "active", "oldest").map((j) => j.key),
    ["w", "j", "s"],
  );
});

test("状態順に切り替えると 止まっている → ユーザー待ち → 進行中 → 済み(同じ状態は元の順)", () => {
  const d = data([
    job("w2", WINDOW_B_JOB_STATE.working, 1, { at: 50 }),
    job("d", WINDOW_B_JOB_STATE.done, 1, { at: 900 }),
    job("w1", WINDOW_B_JOB_STATE.working, 1, { at: 10 }),
    job("j", WINDOW_B_JOB_STATE.waiting, 1, { at: 1 }),
    job("s", WINDOW_B_JOB_STATE.stalled, 1, { at: 2 }),
  ]);
  assert.deepEqual(
    visibleJobs(d, "active", "status").map((j) => j.key),
    ["s", "j", "w2", "w1"],
  );
  assert.deepEqual(
    visibleJobs(d, "done", "status").map((j) => j.key),
    ["d"],
  );
});

test("at が欠けた仕事は束ねた指示の最も古い時刻で並べ、それも無ければ一番下", () => {
  const d = data([
    job("missing", WINDOW_B_JOB_STATE.working),
    job("kids", WINDOW_B_JOB_STATE.working, 2, {
      children: [{ key: "k1", at: 500 }, { key: "k2" }],
    }),
    job("has", WINDOW_B_JOB_STATE.working, 1, { at: 400 }),
  ]);
  assert.deepEqual(
    visibleJobs(d, "active", "newest").map((j) => j.key),
    ["kids", "has", "missing"],
  );
  assert.deepEqual(
    visibleJobs(d, "active", "oldest").map((j) => j.key),
    ["missing", "has", "kids"],
  );
});

test("同じ時刻どうしはサーバの並びを崩さない", () => {
  const d = data([
    job("a", WINDOW_B_JOB_STATE.working, 1, { at: 100 }),
    job("b", WINDOW_B_JOB_STATE.working, 1, { at: 100 }),
    job("c", WINDOW_B_JOB_STATE.working, 1, { at: 100 }),
  ]);
  for (const sort of SORT_MODES) {
    assert.deepEqual(
      visibleJobs(d, "active", sort).map((j) => j.key),
      ["a", "b", "c"],
      sort,
    );
  }
});

function item(key: string, at: number | undefined, extra: Record<string, unknown> = {}) {
  return {
    key,
    at,
    atText: "11/09 10:00",
    kind: WINDOW_B_KIND.working,
    alert: null,
    warn: null,
    ...extra,
  };
}

function itemData(items: unknown[]) {
  return {
    items,
    total: items.length,
    alerts: 0,
    warns: 0,
  } as unknown as WindowBInstructionsOutput;
}

test("仕事の行が無い古いサーバ(指示の行)でも、既定は新しい順・古い順は逆", () => {
  const d = itemData([item("a", 100), item("b", 300), item("c", 200)]);
  assert.deepEqual(
    visibleRows(d, "active").map((r) => r.key),
    ["b", "c", "a"],
  );
  assert.deepEqual(
    visibleRows(d, "active", "oldest").map((r) => r.key),
    ["a", "c", "b"],
  );
});

test("指示の行は at が欠けても落ちず、一番古い側に置く(一時的な順が崩れない)", () => {
  const d = itemData([item("a", 100), item("x", undefined), item("b", 300)]);
  assert.deepEqual(
    visibleRows(d, "active").map((r) => r.key),
    ["b", "a", "x"],
  );
});

test("状態順の説明は、仕事の行でも指示の行でも当てはまる文にする", () => {
  const hint = sortHint("status");
  assert.ok(!hint.includes("ユーザー待ち"), "指示の行(rowOrder)には無い語を出さない");
  assert.equal(sortNote("status"), null);
  // 指示の行の新しい順だけ赤が日時に関係なく先頭に来るので、その1行を添える(仕事の行・古い順は名前どおり)
  assert.ok((sortNote("newest") ?? "").includes("先頭"));
  assert.equal(sortNote("oldest"), null);
  assert.equal(sortNote("newest", true), null);
  assert.equal(sortNote("oldest", true), null);
});

test("新しい順でも、日時の古い赤の指示は赤で無い指示より先頭に出る(見出しの「赤 N」と食い違わせない)", () => {
  const d = itemData([
    item("plain-new", 900),
    item("alert-old", 100, { alert: "未確認" }),
    item("plain-mid", 500),
    item("alert-mid", 300, { alert: "未確認" }),
  ]);
  assert.deepEqual(
    visibleRows(d, "active").map((r) => r.key),
    ["alert-mid", "alert-old", "plain-new", "plain-mid"],
  );
  // 古い順は純粋な時刻順(赤を先頭へ寄せない)
  assert.deepEqual(
    visibleRows(d, "active", "oldest").map((r) => r.key),
    ["alert-old", "alert-mid", "plain-mid", "plain-new"],
  );
});

test("古い順では、赤の指示を日時に関係なく先頭へ寄せない(純粋な時刻順)", () => {
  const d = itemData([item("plain-old", 100), item("alert-new", 900, { alert: "未確認" })]);
  assert.deepEqual(
    visibleRows(d, "active", "oldest").map((r) => r.key),
    ["plain-old", "alert-new"],
  );
  assert.deepEqual(
    visibleJobs(
      data([
        job("w-old", WINDOW_B_JOB_STATE.working, 1, { at: 100 }),
        job("s-new", WINDOW_B_JOB_STATE.stalled, 1, { at: 900 }),
      ]),
      "active",
      "oldest",
    ).map((j) => j.key),
    ["w-old", "s-new"],
  );
});

test("並びの名前は日本語の3つ", () => {
  assert.deepEqual(SORT_MODES.map(sortLabel), ["新しい順", "古い順", "状態順"]);
});

test("選んだ並びは端末に覚え、次に読むと残っている", () => {
  const store = new Map<string, string>();
  const storage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  };
  // 何も無いときは既定=新しい順
  assert.equal(loadStoredSort(storage), "newest");
  assert.equal(saveStoredSort(storage, "oldest"), true);
  assert.equal(store.get(SORT_STORAGE_KEY), "oldest");
  assert.equal(loadStoredSort(storage), "oldest");
  assert.equal(saveStoredSort(storage, "status"), true);
  assert.equal(loadStoredSort(storage), "status");
});

test("端末に書けない・読めない・知らない値のときは新しい順で落ちない", () => {
  const broken = {
    getItem() {
      throw new Error("SecurityError");
    },
    setItem() {
      throw new Error("QuotaExceededError");
    },
  };
  assert.equal(loadStoredSort(undefined), "newest");
  assert.equal(loadStoredSort(null), "newest");
  assert.equal(loadStoredSort(broken), "newest");
  assert.equal(saveStoredSort(broken, "oldest"), false);
  const unknown = { getItem: () => "なにか", setItem: () => {} };
  assert.equal(loadStoredSort(unknown), "newest");
});

test("古いサーバ(jobs が無い)では空を返し、items の表示を壊さない", () => {
  assert.deepEqual(visibleJobs(null, "active"), []);
  assert.deepEqual(visibleJobs({} as WindowBInstructionsOutput, "active"), []);
});

test("jobStateRank は 止まっている → ユーザー待ち → 進行中 → 済み", () => {
  const ranks = [
    jobStateRank(WINDOW_B_JOB_STATE.stalled),
    jobStateRank(WINDOW_B_JOB_STATE.waiting),
    jobStateRank(WINDOW_B_JOB_STATE.working),
    jobStateRank(WINDOW_B_JOB_STATE.done),
  ];
  assert.deepEqual(
    ranks,
    [...ranks].sort((a, b) => a - b),
  );
  // 知らない語は済みより手前(動いている側)に置く
  assert.ok(jobStateRank("なにか") < jobStateRank(WINDOW_B_JOB_STATE.done));
});

test("jobCountText は動いている仕事の数だけを出す(指示の数ではない)", () => {
  const d = data([
    job("s", WINDOW_B_JOB_STATE.stalled),
    job("s2", WINDOW_B_JOB_STATE.stalled),
    job("j", WINDOW_B_JOB_STATE.waiting),
    job("w", WINDOW_B_JOB_STATE.working),
    job("d", WINDOW_B_JOB_STATE.done),
  ]);
  assert.equal(jobCountText(d), "止まっている 2 / ユーザー待ち 1 / 進行中 1");
  assert.equal(jobCountText(null), null);
});

test("済みの折りたたみボタンは件数つき、開いたら一覧にもどる", () => {
  assert.equal(jobDoneButtonText("active", 7), "済み(7件)");
  assert.equal(jobDoneButtonText("done", 7), "一覧にもどる");
  assert.equal(jobEmptyText("active"), "動いている仕事はありません");
  assert.equal(jobEmptyText("done"), "直近3日の済みはありません");
});

test("指示の数は2件以上のときだけ出す", () => {
  assert.equal(jobCountLabel({ count: 1 }), null);
  assert.equal(jobCountLabel({ count: 2 }), "指示2件");
});

test("子の状態は状態の語→段階名→種別の順に出す", () => {
  assert.equal(jobChildStateText({ jobState: WINDOW_B_JOB_STATE.done }), "済み");
  assert.equal(jobChildStateText({ jobState: WINDOW_B_JOB_STATE.stalled }), "止まっている");
  assert.equal(jobChildStateText({ stage: "作業中" }), "作業中");
  assert.equal(jobChildStateText({ kind: "受付済み" }), "受付済み");
  assert.equal(jobChildStateText({}), "");
});
