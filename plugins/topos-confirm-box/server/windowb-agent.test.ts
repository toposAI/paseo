import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { resolveWindowBAgentCandidates, windowBOpenErrorText } from "./windowb-agent.js";

const ID_A = "96dcd612-0850-4861-9f84-4c9220be92db";
const ID_B = "dd433f11-5201-40f8-b873-c3fbd752fe65";

function stateDir(opts: { fable?: string; b?: string } = {}): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "windowb-agent-"));
  if (opts.fable !== undefined) fs.writeFileSync(path.join(dir, "fable_window.id"), opts.fable);
  if (opts.b !== undefined) {
    fs.mkdirSync(path.join(dir, "windows"), { recursive: true });
    fs.writeFileSync(path.join(dir, "windows", "B.id"), opts.b);
  }
  return dir;
}

test("候補は Python と同じ順(windows/B.id → fable_window.id)", () => {
  const dir = stateDir({ fable: ID_A + "\n", b: ID_B + "\n" });
  const r = resolveWindowBAgentCandidates({}, dir);
  assert.deepEqual(r.candidateIds, [ID_B, ID_A]);
  assert.equal(r.reason, "ok");
});

test("登録ファイルを変えると次に引いた候補も変わる(再組み立てなし)", () => {
  const dir = stateDir({ fable: ID_A + "\n", b: ID_B + "\n" });
  assert.deepEqual(resolveWindowBAgentCandidates({}, dir).candidateIds, [ID_B, ID_A]);
  fs.writeFileSync(path.join(dir, "windows", "B.id"), ID_A + "\n");
  assert.deepEqual(resolveWindowBAgentCandidates({}, dir).candidateIds, [ID_A]);
});

test("片方だけあるときは読めた方だけを返す", () => {
  assert.deepEqual(resolveWindowBAgentCandidates({}, stateDir({ b: ID_B + "\n" })).candidateIds, [
    ID_B,
  ]);
  assert.deepEqual(
    resolveWindowBAgentCandidates({}, stateDir({ fable: ID_A + "\n" })).candidateIds,
    [ID_A],
  );
});

test("登録が無いときは no_registration", () => {
  const r = resolveWindowBAgentCandidates({}, stateDir());
  assert.deepEqual(r.candidateIds, []);
  assert.equal(r.reason, "no_registration");
  assert.match(windowBOpenErrorText(r), /登録がありません/);
});

test("登録が空・壊れているときは empty_or_broken", () => {
  const r = resolveWindowBAgentCandidates({}, stateDir({ fable: "", b: "not-an-id\n" }));
  assert.equal(r.reason, "empty_or_broken");
  assert.match(windowBOpenErrorText(r), /壊れています/);
  const one = resolveWindowBAgentCandidates({}, stateDir({ fable: "hello\n" }));
  assert.equal(one.reason, "empty_or_broken");
});

test("壊れた登録があっても読めた候補があれば ok", () => {
  const r = resolveWindowBAgentCandidates({}, stateDir({ fable: ID_A + "\n", b: "broken\n" }));
  assert.equal(r.reason, "ok");
  assert.deepEqual(r.candidateIds, [ID_A]);
});

test("環境変数の上書き(検証用)", () => {
  const r = resolveWindowBAgentCandidates(
    { TOPOS_WINDOW_B_AGENT_ID: ID_B },
    stateDir({ fable: ID_A + "\n" }),
  );
  assert.deepEqual(r.candidateIds, [ID_B]);
  assert.equal(r.source, "env");
});
