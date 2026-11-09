import assert from "node:assert/strict";
import test from "node:test";

import { WINDOW_B_JOB_STATE, type WindowBInstructionsOutput } from "./contract.js";
import {
  jobChildStateText,
  jobCountLabel,
  jobCountText,
  jobDoneButtonText,
  jobEmptyText,
  jobStateRank,
  jobTruncationNote,
  visibleJobs,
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

test("visibleJobs は既定で済みを隠し、済みだけの表示にも切り替わる", () => {
  const d = data([
    job("w", WINDOW_B_JOB_STATE.working),
    job("d", WINDOW_B_JOB_STATE.done),
    job("s", WINDOW_B_JOB_STATE.stalled),
    job("j", WINDOW_B_JOB_STATE.waiting),
  ]);
  assert.deepEqual(
    visibleJobs(d, "active").map((j) => j.key),
    ["s", "j", "w"],
  );
  assert.deepEqual(
    visibleJobs(d, "done").map((j) => j.key),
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
    visibleJobs(d, "active").map((j) => j.key),
    ["s", "w1", "w2"],
  );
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

test("仕事の切り詰めは仕事の数で数える", () => {
  const d = data([job("a", WINDOW_B_JOB_STATE.working)], { jobTotal: 12 });
  assert.equal(jobTruncationNote(d), "全12件中 上位1件を表示");
  assert.equal(jobTruncationNote(d, true), "上位1件を表示");
  const whole = data([job("a", WINDOW_B_JOB_STATE.working)], { jobTotal: 1 });
  assert.equal(jobTruncationNote(whole), null);
});

test("子の状態は状態の語→段階名→種別の順に出す", () => {
  assert.equal(jobChildStateText({ jobState: WINDOW_B_JOB_STATE.done }), "済み");
  assert.equal(jobChildStateText({ jobState: WINDOW_B_JOB_STATE.stalled }), "止まっている");
  assert.equal(jobChildStateText({ stage: "作業中" }), "作業中");
  assert.equal(jobChildStateText({ kind: "受付済み" }), "受付済み");
  assert.equal(jobChildStateText({}), "");
});
