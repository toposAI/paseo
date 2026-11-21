/**
 * 確認箱の「決定の取り消し(戻す)」(2026-11-18 ユーザー「落ち間違えたときに戻す手段がない」)。
 * 並び(新しい順)・取り消しの追記・決定の行が残ること・Vault ノートが open へ戻ること・回答原文が残ること。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { ConfirmBoxItem } from "../shared/contract.js";
import { judgmentTabRows } from "../shared/contract.js";
import { appendDecision, appendUndo, parsePendingRecords, readConfirmBox } from "./box.js";
import { answerVaultDecision, readVaultDecisions, reopenVaultDecision } from "./vault-decisions.js";

function item(over: Partial<ConfirmBoxItem>): ConfirmBoxItem {
  return {
    id: "x",
    kind: "box",
    priority: "normal",
    subrank: 0,
    group: null,
    subject: "s",
    summary: "m",
    background: "",
    source: "src",
    threadRef: null,
    stoppedCount: 0,
    options: [],
    recommended: null,
    state: "new",
    urgency: "normal",
    judgment: true,
    key: null,
    agentId: null,
    workspaceId: null,
    ts: 1,
    ...over,
  };
}

test("決定済みは決めた時刻の新しい順に並び、未決定は上に残る", () => {
  const opt = [{ id: "a", label: "A" }];
  const rows = [
    item({ id: "d-old", state: "approved", ts: 900, decidedAt: 100, options: opt }),
    item({ id: "open", state: "new", ts: 1, options: opt }),
    item({ id: "d-new", state: "approved", ts: 1, decidedAt: 300, options: opt }),
    item({ id: "d-mid", state: "approved", ts: 2, decidedAt: 200, options: opt }),
  ];
  const ids = judgmentTabRows(rows, { showDone: true, prio: null, newestFirst: false }).map(
    (r) => r.id,
  );
  assert.deepEqual(ids, ["open", "d-new", "d-mid", "d-old"]);
});

test("undo より古い ts の decision が後から追記されても復活しない(Python と同じ規則)", () => {
  const parsed = parsePendingRecords([
    { t: "decision", key: "k", ts: 10, chosen: "a" },
    { t: "undo", key: "k", ts: 20 },
    { t: "decision", key: "k", ts: 15, chosen: "a" },
  ]);
  assert.equal(parsed.decidedKeys.has("k"), false);
});

test("後ろに undo 行が来た key は未決定に戻り、decision 行は読み手に残る", () => {
  const parsed = parsePendingRecords([
    { key: "k", judgment: true, options: [{ id: "a", label: "A" }] },
    { t: "decision", key: "k", ts: 10, chosen: "a" },
    { t: "undo", key: "k", ts: 20 },
  ]);
  assert.equal(parsed.decidedKeys.has("k"), false);
  assert.equal(parsed.decidedAt.has("k"), false);
  // undo の後に決め直したら、決め直した時刻で決定済み
  const again = parsePendingRecords([
    { t: "decision", key: "k", ts: 10, chosen: "a" },
    { t: "undo", key: "k", ts: 20 },
    { t: "decision", key: "k", ts: 30, chosen: "b" },
  ]);
  assert.equal(again.decidedKeys.has("k"), true);
  assert.equal(again.decidedAt.get("k"), 30);
});

test("台帳: 取り消しは追記で、決定の行は消えない。箱の読み出しで未決定へ戻る", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "undo-ledger-"));
  const file = path.join(dir, "pending_user_decisions.jsonl");
  fs.writeFileSync(
    file,
    `${JSON.stringify({ key: "k1", subject: "件名", priority: "normal", judgment: true, options: [{ id: "a", label: "A" }], ts: 5 })}\n`,
  );
  const decided = {
    key: "k1",
    chosen: "a",
    recommended: null,
    depth: "list",
    reason: "",
    source: "t",
  };
  appendDecision(dir, decided, 1000);
  let items = readConfirmBox(dir).items.filter((i) => i.key === "k1");
  assert.equal(items.length, 1);
  assert.equal(items[0].state, "approved");
  assert.equal(items[0].decidedAt, 1000);

  appendUndo(dir, { key: "k1", prevChosen: "a", notified: true, source: "test" }, 2000);
  const lines = fs
    .readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  assert.equal(lines.length, 3, "追記のみ(行が減らない)");
  assert.equal(lines[1].t, "decision", "戻す前の決定の行が残る");
  assert.equal(lines[2].t, "undo");
  assert.equal(lines[2].key, "k1");
  assert.equal(lines[2].ts, 2000);
  assert.equal(lines[2].undone_by, "user");
  assert.equal(lines[2].notified, true);
  items = readConfirmBox(dir).items.filter((i) => i.key === "k1");
  assert.equal(items[0].state, "new", "未決定の列へ戻る");
  assert.equal(items[0].decidedAt, undefined);
});

function vaultEnv(): { env: NodeJS.ProcessEnv; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "undo-vault-"));
  return { env: { ...process.env, TOPOS_CONFIRM_BOX_DECISION_NOTE_DIR: dir }, dir };
}

const NOTE = `---
id: j-20261118-undo
state: open
priority: design
answered_at: null
route: null
legacy_keys: []
modified_history:
- 2026-11-18 10:00 (user)
---
# 戻すノート

## 背景
背景。

## 選択肢と推奨
a 維持=推奨 / b 取り消す

## 回答原文と日時
- (未回答)
`;

test("Vault ノート: 答えると決定済みに出て、戻すと open へ戻り回答原文は残る", () => {
  const { env, dir } = vaultEnv();
  const file = path.join(dir, "j-20261118-undo.md");
  fs.writeFileSync(file, NOTE);
  answerVaultDecision(
    { key: "vault:j-20261118-undo", chosenId: "b", chosenLabel: "取り消す", reason: "" },
    new Date(2026, 10, 18, 12, 0, 0),
    env,
  );
  let read = readVaultDecisions(env);
  assert.equal(read.items.length, 0);
  assert.equal(read.decided.length, 1);
  assert.equal(read.decided[0].state, "approved");
  assert.equal(read.decided[0].decidedAt, new Date(2026, 10, 18, 12, 0, 0).getTime());

  const r = reopenVaultDecision("vault:j-20261118-undo", new Date(2026, 10, 18, 13, 0, 0), env);
  assert.match(r.prev, /選択 b/);
  const text = fs.readFileSync(file, "utf8");
  assert.match(text, /^state: open$/m);
  assert.match(text, /^reopened_at: /m);
  assert.doesNotMatch(text, /^answered_at:/m, "答え済み印は外す(子スレ伝達が答えと読まないように)");
  assert.match(text, /選択 b「取り消す」/, "戻す前の回答原文は残る");
  assert.match(text, /決定を戻しました/);
  assert.match(text, /確認箱で決定を戻した/);
  read = readVaultDecisions(env);
  assert.equal(read.items.length, 1, "未決定の列に戻る");
  assert.equal(read.decided.length, 0);

  // 戻した後はもう一度答えられる(選び直し)
  answerVaultDecision(
    { key: "vault:j-20261118-undo", chosenId: "a", chosenLabel: "維持", reason: "" },
    new Date(),
    env,
  );
  assert.equal(readVaultDecisions(env).decided.length, 1);
});

test("戻す対象でない(open の)ノートは書き換えずに断る", () => {
  const { env, dir } = vaultEnv();
  const file = path.join(dir, "j-20261118-undo.md");
  fs.writeFileSync(file, NOTE);
  assert.throws(
    () => reopenVaultDecision("vault:j-20261118-undo", new Date(), env),
    /戻す対象ではありません/,
  );
  assert.equal(fs.readFileSync(file, "utf8"), NOTE);
});

test("取り消しの配線: RPC・知らせ(受け箱)・台帳追記・画面の戻すボタンと2度押し確認", () => {
  const server = fs.readFileSync(new URL("../index.server.ts", import.meta.url), "utf8");
  const handler = server.slice(server.indexOf("server.handle(confirmBoxUndoRpc"));
  assert.match(handler, /reopenVaultDecision\(/);
  assert.match(handler, /enqueueFromPane\(/, "投函元へは受け箱経由で知らせる");
  assert.match(handler, /appendUndo\(/);
  assert.match(handler, /巻き戻しはしていません/, "進んだ作業の巻き戻しはしない旨を知らせる");
  const view = fs.readFileSync(new URL("../client/ConfirmBoxView.tsx", import.meta.url), "utf8");
  assert.match(view, /testID="card-undo"/);
  assert.match(view, /もう一度押すと戻します/);
  assert.match(view, /undoArmed/);
});

test("決定済みから戻せる: 印(ack)が残っていても戻すボタンは押せ、決定済みカードにも戻すがある", () => {
  // 2026-11-21 ユーザー「確認箱押し間違えた…決定済み表示から戻せるようにしてって言ったけどなおってない」。
  // 決定済みのカードは一覧に残る作りなので、押した印(ack)を消さないと `busy` が立ちっぱなしになり、
  // 戻すボタンが `disabled` のままで押せなかった。同じことが二度起きないよう、配線を直接確かめる。
  const view = fs.readFileSync(new URL("../client/ConfirmBoxView.tsx", import.meta.url), "utf8");
  const itemCard = view.slice(view.indexOf("function ItemCard("));
  const undoBtn = itemCard.slice(itemCard.indexOf('testID="card-undo"'));
  assert.match(undoBtn.slice(0, 300), /disabled=\{undoing\}/, "戻すの実行中だけ止める");
  assert.doesNotMatch(undoBtn.slice(0, 300), /disabled=\{busy\}/, "ack が残ると押せなくなる");
  // 決定済み(approved)になった項目の ack は一覧から消えるのを待たずに捨てる。
  const cleanup = view.slice(view.indexOf("const decided = new Set("));
  assert.match(cleanup.slice(0, 400), /decided\.has\(id\)/, "approved の印を捨てる");
  // UIの最終チェックカード(approved)も決定済みなので、同じ戻す経路を持つ。
  const ufc = fs.readFileSync(new URL("../client/UiFinalCheckCard.tsx", import.meta.url), "utf8");
  assert.match(ufc, /testID="ufc-undo"/);
  assert.match(ufc, /onUndo: \(item: ConfirmBoxItem\) => Promise<void>/);
  assert.match(view, /onUndo=\{undoDecision\}/);
});
