import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { ConfirmBoxItem } from "../shared/contract.js";
import { isNotificationItem } from "../shared/contract.js";
import { foldBoxEvents } from "./box.js";
import {
  answerClaimingNote,
  answerVaultDecision,
  applyVaultSource,
  bundleNotifications,
  keepsBoxRow,
  LEGACY_CUTOVER_MS,
  parseDecisionNote,
  parseOptions,
  readVaultDecisions,
  readVaultDecisionsAsync,
} from "./vault-decisions.js";

const NOTE = (id: string, state: string, extra = "") => `---
id: ${id}
state: ${state}
priority: design
raised: 2026-10-22
answered_at: null
route: null
materials: ${state === "waiting_materials" ? "差分の整理" : "null"}
legacy_keys: []
modified_history:
- 2026-10-22 23:06 (user)
---
# 題名 ${id}

## 背景
背景の1行目。
2行目。

## 選択肢と推奨
a 維持(このまま)=推奨 / b 取り消す

## 回答原文と日時
- (未回答)

## 実行状況
- [ ] 待ち
${extra}`;

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "vault-decisions-"));
}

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
    judgment: false,
    key: null,
    agentId: null,
    workspaceId: null,
    ts: 1,
    ...over,
  };
}

test("parseOptions: 推奨の印を外して id と推奨を取る / 2つ未満は空", () => {
  const r = parseOptions("a 維持(このまま)=推奨 / b 取り消す");
  assert.deepEqual(r.options, [
    { id: "a", label: "維持(このまま)" },
    { id: "b", label: "取り消す" },
  ]);
  assert.equal(r.recommended, "a");
  assert.deepEqual(parseOptions("自由記述").options, []);
});

test("parseOptions: 英小文字の名前の id(バグ報告の承認ノート)も選択肢にする", () => {
  const r = parseOptions(
    "both 両方承認(修正を反映して返信も送る)(推奨) / reflect_only 反映のみ(返信案は差し戻し) / rework 差し戻し(チャット欄のコメントを入れて作り直す) / reject 却下(何もしない)",
  );
  assert.deepEqual(
    r.options.map((o) => o.id),
    ["both", "reflect_only", "rework", "reject"],
  );
  assert.equal(r.recommended, "both");
  assert.equal(r.options[0].label, "両方承認(修正を反映して返信も送る)");
  // 日本語だけの文章・大文字始まりは選択肢にしない
  assert.deepEqual(parseOptions("どちらでもよい / 任せる").options, []);
  assert.deepEqual(parseOptions("Approve this / Reject that").options, []);
});

test("open だけ画面に出し、waiting_materials は件数だけ・answered/superseded は出さない", () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, "j-1.md"), NOTE("j-1", "open"));
  fs.writeFileSync(path.join(dir, "j-2.md"), NOTE("j-2", "waiting_materials"));
  fs.writeFileSync(path.join(dir, "j-3.md"), NOTE("j-3", "answered"));
  fs.writeFileSync(path.join(dir, "j-4.md"), NOTE("j-4", "superseded"));
  fs.writeFileSync(path.join(dir, "_発言ログ.md"), "x");
  const r = readVaultDecisions({ TOPOS_CONFIRM_BOX_DECISION_NOTE_DIR: dir });
  assert.equal(r.error, null);
  assert.deepEqual(r.items.map((i) => i.key).sort(), ["vault:j-1"]);
  assert.equal(r.waiting, 1);
  const o = r.items.find((i) => i.key === "vault:j-1");
  assert.equal(o?.judgment, true);
  assert.equal(o?.recommended, "a");
  assert.equal(o?.priority, "design");
});

test("バックアップ配下は読まない", () => {
  const r = readVaultDecisions({
    TOPOS_CONFIRM_BOX_DECISION_NOTE_DIR: "/Users/x/Documents/Obsidian-Git/05_Projects/ユーザー判断",
  });
  assert.match(r.error ?? "", /バックアップ/);
  assert.equal(r.items.length, 0);
});

test("答えるとノートが answered になり、未回答行が回答に置き換わる", () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, "j-1.md"), NOTE("j-1", "open"));
  const env = { TOPOS_CONFIRM_BOX_DECISION_NOTE_DIR: dir };
  answerVaultDecision(
    { key: "vault:j-1", chosenId: "a", chosenLabel: "維持", reason: "" },
    new Date(2026, 9, 24, 20, 5, 9),
    env,
  );
  const text = fs.readFileSync(path.join(dir, "j-1.md"), "utf8");
  assert.match(text, /^state: answered$/m);
  assert.match(text, /^answered_at: 2026-10-24 20:05:09[+-]\d\d:\d\d$/m);
  assert.match(text, /^route: chat$/m);
  assert.match(text, /^- "2026-10-24 20:05 \(user: 確認箱で回答\)"$/m);
  assert.match(text, /- 「2026-10-24 20:05 \(確認箱\): 選択 a「維持」」/);
  assert.doesNotMatch(text, /\(未回答\)/);
  assert.match(text, /## 実行状況/);
  assert.equal(readVaultDecisions(env).items.length, 0);
  assert.throws(
    () =>
      answerVaultDecision(
        { key: "vault:j-1", chosenId: "b", chosenLabel: null, reason: "" },
        new Date(),
        env,
      ),
    /上書きしません/,
  );
  assert.deepEqual(
    fs.readdirSync(dir).filter((n) => n.startsWith(".")),
    [],
  );
});

test("不正な key / 外へ出る id は書かない", () => {
  const dir = tmpDir();
  const env = { TOPOS_CONFIRM_BOX_DECISION_NOTE_DIR: dir };
  for (const key of ["vault:../evil", "vault:j-1/../../x", "other:j-1"]) {
    assert.throws(() =>
      answerVaultDecision({ key, chosenId: "a", chosenLabel: null, reason: "" }, new Date(), env),
    );
  }
});

test("箱側の旧 judgment 行・旧形式は隠し、permit と通知は残す", () => {
  const legacy = item({ id: "a", judgment: true });
  const opt = item({ id: "b", options: [{ id: "a", label: "A" }] });
  const permit = item({ id: "c", kind: "permit" });
  const note = item({ id: "d", source: "watchdog" });
  const vault = parseDecisionNote(NOTE("j-9", "open"), 5) as ConfirmBoxItem;
  const r = applyVaultSource([legacy, opt, permit, note], [vault]);
  assert.deepEqual(
    r.items.map((i) => i.id),
    ["c", "d", vault.id],
  );
  assert.deepEqual(
    r.hidden.map((i) => i.id),
    ["a", "b"],
  );
});

test("UFC 行はノートが claim しても箱側を残し、ノート由来項目を除く。通常 judgment は従来どおり隠す", () => {
  const dir = tmpDir();
  fs.writeFileSync(
    path.join(dir, "j-ufc.md"),
    NOTE("j-ufc", "open").replace("legacy_keys: []", "legacy_keys: [ufc-1]"),
  );
  fs.writeFileSync(
    path.join(dir, "j-nor.md"),
    NOTE("j-nor", "open").replace("legacy_keys: []", "legacy_keys: [nor-1]"),
  );
  const read = readVaultDecisions({ TOPOS_CONFIRM_BOX_DECISION_NOTE_DIR: dir });
  const ufc = item({
    id: "u",
    judgment: true,
    key: "ufc-1",
    group: "ui-final-check",
    subject: "UIの最終チェック: 画面",
    options: [
      { id: "a", label: "OK" },
      { id: "b", label: "直す" },
    ],
  });
  const nor = item({ id: "n", judgment: true, key: "nor-1" });
  const r = applyVaultSource([ufc, nor], read.items, false, read.claimedKeys, read.claimedBy);
  assert.deepEqual(
    r.items.map((i) => i.id),
    ["u", ...read.items.filter((i) => i.key === "vault:j-nor").map((i) => i.id)],
  );
  assert.equal(read.items.length, 2);
  assert.deepEqual(
    r.hidden.map((i) => i.id),
    ["n"],
  );
  // Vault を読めなかったときは変えない(両方残る)
  const f = applyVaultSource([ufc, nor], [], true, read.claimedKeys, read.claimedBy);
  assert.deepEqual(
    f.items.map((i) => i.id),
    ["u", "n"],
  );
});

test("画像つきの判断行はノートが claim しても箱側を残し、ノート由来の項目を除く(画像が落ちない)", () => {
  const dir = tmpDir();
  fs.writeFileSync(
    path.join(dir, "j-img.md"),
    NOTE("j-img", "open").replace("legacy_keys: []", "legacy_keys: [img-1]"),
  );
  const read = readVaultDecisions({ TOPOS_CONFIRM_BOX_DECISION_NOTE_DIR: dir });
  assert.equal(read.items.length, 1);
  const img = item({
    id: "i",
    judgment: true,
    key: "img-1",
    images: [{ data: "QUJD", mimeType: "image/png" }],
  });
  const r = applyVaultSource([img], read.items, false, read.claimedKeys, read.claimedBy);
  // 箱側の行(画像つき)が残り、ノート由来のカードは出ない=二重表示にならない
  assert.deepEqual(
    r.items.map((i) => i.id),
    ["i"],
  );
  assert.equal(r.items[0].images?.length, 1);
  assert.deepEqual(r.hidden, []);
});

test("画像なしの判断行は従来どおりノート由来に置き換わる(退行なし)", () => {
  const dir = tmpDir();
  fs.writeFileSync(
    path.join(dir, "j-img.md"),
    NOTE("j-img", "open").replace("legacy_keys: []", "legacy_keys: [img-1]"),
  );
  const read = readVaultDecisions({ TOPOS_CONFIRM_BOX_DECISION_NOTE_DIR: dir });
  const plain = item({ id: "p", judgment: true, key: "img-1" });
  const r = applyVaultSource([plain], read.items, false, read.claimedKeys, read.claimedBy);
  assert.deepEqual(
    r.items.map((i) => i.id),
    read.items.map((i) => i.id),
  );
  assert.deepEqual(
    r.hidden.map((i) => i.id),
    ["p"],
  );
});

test("画像つきの箱側の行で答えるとノートも閉じる(keepsBoxRow の判定で呼ぶ)", () => {
  const dir = tmpDir();
  fs.writeFileSync(
    path.join(dir, "j-img.md"),
    NOTE("j-img", "open").replace("legacy_keys: []", "legacy_keys: [img-1]"),
  );
  const env = { TOPOS_CONFIRM_BOX_DECISION_NOTE_DIR: dir };
  const img = item({
    id: "i",
    judgment: true,
    key: "img-1",
    images: [{ data: "QUJD", mimeType: "image/png" }],
  });
  const file = answerClaimingNote("img-1", keepsBoxRow(img), "a", "維持", "", new Date(), env);
  assert.equal(path.basename(file ?? ""), "j-img.md");
  assert.match(fs.readFileSync(path.join(dir, "j-img.md"), "utf8"), /^state: answered$/m);
});

test("keepsBoxRow: 画像つきの行と UFC 行は残し、どちらでもない行は残さない", () => {
  assert.equal(keepsBoxRow(item({ images: [{ data: "QUJD", mimeType: "image/png" }] })), true);
  assert.equal(
    keepsBoxRow(
      item({
        group: "ui-final-check",
        subject: "UIの最終チェック: 画面",
        options: [
          { id: "a", label: "OK" },
          { id: "b", label: "直す" },
        ],
      }),
    ),
    true,
  );
  assert.equal(keepsBoxRow(item({ images: [] })), false);
  assert.equal(keepsBoxRow(item({})), false);
});

test("answered のノートが claim する UFC 行は復活させず従来どおり隠す", () => {
  const dir = tmpDir();
  fs.writeFileSync(
    path.join(dir, "j-ufc.md"),
    NOTE("j-ufc", "answered").replace("legacy_keys: []", "legacy_keys: [ufc-1]"),
  );
  const read = readVaultDecisions({ TOPOS_CONFIRM_BOX_DECISION_NOTE_DIR: dir });
  const ufc = item({
    id: "u",
    judgment: true,
    key: "ufc-1",
    group: "ui-final-check",
    subject: "UIの最終チェック: 画面",
  });
  const r = applyVaultSource([ufc], read.items, false, read.claimedKeys, read.claimedBy);
  assert.deepEqual(
    r.hidden.map((i) => i.id),
    ["u"],
  );
});

test("UFC 行への回答は claim しているノートも answered にする。UFC でなければ触らない", () => {
  const dir = tmpDir();
  fs.writeFileSync(
    path.join(dir, "j-ufc.md"),
    NOTE("j-ufc", "open").replace("legacy_keys: []", "legacy_keys: [ufc-1]"),
  );
  const env = { TOPOS_CONFIRM_BOX_DECISION_NOTE_DIR: dir };
  assert.equal(answerClaimingNote("ufc-1", false, "a", "OK", "", new Date(), env), null);
  assert.equal(answerClaimingNote("vault:j-ufc", true, "a", "OK", "", new Date(), env), null);
  assert.equal(answerClaimingNote("none", true, "a", "OK", "", new Date(), env), null);
  assert.match(fs.readFileSync(path.join(dir, "j-ufc.md"), "utf8"), /^state: open$/m);
  const file = answerClaimingNote("ufc-1", true, "a", "OK", "", new Date(), env);
  assert.equal(path.basename(file ?? ""), "j-ufc.md");
  assert.match(fs.readFileSync(path.join(dir, "j-ufc.md"), "utf8"), /^state: answered$/m);
});

test("hide イベントで隠れ、unhide で戻る", () => {
  const base = { t: "item", ts: 1, id: "i1", subject: "x" };
  const hidden = foldBoxEvents([base, { t: "hide", id: "i1", ts: 2 }]);
  assert.equal(hidden.size, 0);
  const back = foldBoxEvents([
    base,
    { t: "hide", id: "i1", ts: 2 },
    { t: "unhide", id: "i1", ts: 3 },
  ]);
  assert.equal(back.size, 1);
});

test("同一 source+内容の未読通知を束ね、既読と別内容は束ねない", () => {
  const a1 = item({
    id: "1",
    ts: 1,
    source: "w",
    subject: "停止",
    summary: "m",
  });
  const a2 = item({
    id: "2",
    ts: 3,
    source: "w",
    subject: "停止",
    summary: "m",
  });
  const a3 = item({
    id: "3",
    ts: 2,
    source: "w",
    subject: "停止",
    summary: "m",
    state: "read",
  });
  const b = item({ id: "4", ts: 4, source: "w", subject: "別", summary: "m" });
  const out = bundleNotifications([a1, a2, a3, b], isNotificationItem);
  assert.deepEqual(out.map((i) => i.id).sort(), ["2", "3", "4"]);
  const rep = out.find((i) => i.id === "2");
  assert.equal(rep?.dupCount, 2);
  assert.deepEqual(rep?.memberIds?.sort(), ["1", "2"]);
});

test("切替後に投函された judgment 行と、Vault 読取失敗時の旧行は隠さない", () => {
  const old = item({ id: "old", judgment: true, ts: 1 });
  const fresh = item({
    id: "fresh",
    judgment: true,
    ts: LEGACY_CUTOVER_MS + 1,
  });
  assert.deepEqual(
    applyVaultSource([old, fresh], []).items.map((i) => i.id),
    ["fresh"],
  );
  assert.deepEqual(
    applyVaultSource([old, fresh], [], true).items.map((i) => i.id),
    ["old", "fresh"],
  );
});

test("legacy_keys を持つノートは(answered でも)箱側の判断行を隠す。permit と無関係な行は残す", () => {
  const dir = tmpDir();
  fs.writeFileSync(
    path.join(dir, "j-1.md"),
    NOTE("j-1", "answered").replace("legacy_keys: []", 'legacy_keys: [box-a, "box-b"]'),
  );
  const r = readVaultDecisions({ TOPOS_CONFIRM_BOX_DECISION_NOTE_DIR: dir });
  assert.deepEqual(r.claimedKeys.sort(), ["box-a", "box-b"]);
  const fresh = (id: string, key: string) =>
    item({ id, key, judgment: true, ts: LEGACY_CUTOVER_MS + 1 });
  const out = applyVaultSource(
    [fresh("x", "box-a"), fresh("y", "box-z"), item({ id: "p", kind: "permit", key: "box-a" })],
    [],
    false,
    r.claimedKeys,
  );
  assert.deepEqual(
    out.items.map((i) => i.id),
    ["y", "p"],
  );
  assert.deepEqual(
    out.hidden.map((i) => i.id),
    ["x"],
  );
  // Vault を読めなかった時は隠さない
  assert.equal(applyVaultSource([fresh("x", "box-a")], [], true, ["box-a"]).items.length, 1);
});

test("legacy_keys は YAML リスト形式でも読む", () => {
  const dir = tmpDir();
  fs.writeFileSync(
    path.join(dir, "j-1.md"),
    NOTE("j-1", "open").replace("legacy_keys: []", "legacy_keys:\n- box-a\n- box-b"),
  );
  const r = readVaultDecisions({ TOPOS_CONFIRM_BOX_DECISION_NOTE_DIR: dir });
  assert.deepEqual(r.claimedKeys.sort(), ["box-a", "box-b"]);
});

test("state が読めないノートは legacy_keys を claim しない(箱の行だけ消えるのを防ぐ)", () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, "j-1.md"), "---\nid: j-1\nlegacy_keys: [box-a]\n---\n# t\n");
  const r = readVaultDecisions({ TOPOS_CONFIRM_BOX_DECISION_NOTE_DIR: dir });
  assert.deepEqual(r.claimedKeys, []);
});

const MAX_NOTES = 1000; // vault-decisions.ts の上限と同じ

test("上限を超えたら古い(ファイル名の小さい)ノートから落とす", () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, "j-20260101-old.md"), NOTE("j-20260101-old", "open"));
  for (let i = 0; i < MAX_NOTES; i++) {
    const id = `j-20261024-n${String(i).padStart(4, "0")}`;
    fs.writeFileSync(path.join(dir, `${id}.md`), NOTE(id, "open"));
  }
  const r = readVaultDecisions({ TOPOS_CONFIRM_BOX_DECISION_NOTE_DIR: dir });
  assert.equal(
    r.items.some((i) => i.key === "vault:j-20260101-old"),
    false,
  );
  assert.equal(r.items.length, MAX_NOTES);
});

test("BOM・クォート付き state は読み、id とファイル名が違うノートは skipped に数える", () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, "j-1.md"), `﻿${NOTE("j-1", '"Open"')}`);
  fs.writeFileSync(path.join(dir, "j-2.md"), NOTE("j-3", "open"));
  const r = readVaultDecisions({ TOPOS_CONFIRM_BOX_DECISION_NOTE_DIR: dir });
  assert.deepEqual(
    r.items.map((i) => i.key),
    ["vault:j-1"],
  );
  assert.deepEqual(
    r.skipped.map((s) => s.name),
    ["j-2.md"],
  );
});

test("シンボリックリンクのノートには書かない / 選択の改行は1行に潰す", () => {
  const dir = tmpDir();
  const real = path.join(tmpDir(), "real.md");
  fs.writeFileSync(real, NOTE("j-1", "open"));
  fs.symlinkSync(real, path.join(dir, "j-1.md"));
  const env = { TOPOS_CONFIRM_BOX_DECISION_NOTE_DIR: dir };
  assert.throws(
    () =>
      answerVaultDecision(
        { key: "vault:j-1", chosenId: "a", chosenLabel: null, reason: "" },
        new Date(),
        env,
      ),
    /シンボリックリンク/,
  );
  fs.rmSync(path.join(dir, "j-1.md"));
  fs.writeFileSync(path.join(dir, "j-1.md"), NOTE("j-1", "open"));
  answerVaultDecision(
    {
      key: "vault:j-1",
      chosenId: "a",
      chosenLabel: null,
      reason: "x\n## 乗っ取り",
    },
    new Date(),
    env,
  );
  assert.ok(!/^## 乗っ取り/m.test(fs.readFileSync(path.join(dir, "j-1.md"), "utf8")));
});

const WITH_THREADS = (ids: string[]) =>
  NOTE("j-t1", "open").replace(
    "legacy_keys: []",
    `threads:\n${ids.map((i) => `- ${i}`).join("\n")}\nlegacy_keys: []`,
  );

const ROUTING = {
  registry: [
    {
      agentId: "e7fd88de-95e9-46a0-b716-b8a87ea936df",
      title: "f80-walltalk-check-design",
      parentAgentId: "afe8d176-d92c-4cb2-933b-8dfe790d3c20",
      parentTitle: "F-80司令塔",
      archived: false,
    },
  ],
  domainCoordinators: {
    general: "1800e2f7-63a5-40b7-9f5f-52e0ba24bb49",
    f80: "afe8d176-d92c-4cb2-933b-8dfe790d3c20",
  },
};

test("チャット宛先: 投函元本人を threadRef にし、答えるスレの表示を付ける(親へは流さない)", () => {
  const parsed = parseDecisionNote(WITH_THREADS(["e7fd88de"]), 1, ROUTING) as ConfirmBoxItem;
  assert.deepEqual(parsed.threadRef, {
    kind: "paseo_agent",
    id: "e7fd88de-95e9-46a0-b716-b8a87ea936df",
  });
  assert.equal(parsed.answerLabel, "f80-walltalk-check-design");
});

test("スレを開く宛先: threads の1本目(=投函元)を threadId に入れる(thread_ref=親 とは別)", () => {
  const parsed = parseDecisionNote(WITH_THREADS(["e7fd88de"]), 1, ROUTING) as ConfirmBoxItem;
  assert.equal(parsed.threadId, "e7fd88de");
  assert.equal(parsed.threadRef?.id, "e7fd88de-95e9-46a0-b716-b8a87ea936df");
});

test("スレを開く宛先: 単一キー thread_id: があれば threads より優先する", () => {
  const text = NOTE("j-t3", "open").replace(
    "legacy_keys: []",
    "thread_id: 3fa4a61a-0000-4000-8000-000000000000\nlegacy_keys: []",
  );
  const parsed = parseDecisionNote(text, 1, ROUTING) as ConfirmBoxItem;
  assert.equal(parsed.threadId, "3fa4a61a-0000-4000-8000-000000000000");
});

test("スレを開く宛先: threads も thread_id も無い旧ノートは threadId が null(従来の宛先へ落ちる)", () => {
  const parsed = parseDecisionNote(NOTE("j-t4", "open"), 1, ROUTING) as ConfirmBoxItem;
  assert.equal(parsed.threadId, null);
});

test("チャット宛先: threads が無いノートは総司令塔が引き取る(投函元不明と明示)", () => {
  const parsed = parseDecisionNote(NOTE("j-t2", "open"), 1, ROUTING) as ConfirmBoxItem;
  assert.equal(parsed.threadRef?.id, ROUTING.domainCoordinators.general);
  assert.match(parsed.answerLabel ?? "", /^投函元不明/);
});

test("却下: superseded になりコメントが逐語で残り、rejected_at が付き、一覧から消える", () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, "j-1.md"), NOTE("j-1", "open"));
  const env = { TOPOS_CONFIRM_BOX_DECISION_NOTE_DIR: dir };
  answerVaultDecision(
    {
      key: "vault:j-1",
      chosenId: null,
      chosenLabel: null,
      reason: "もう解決済み: 前提が違う",
      reject: true,
    },
    new Date(2026, 9, 25, 9, 30, 0),
    env,
  );
  const text = fs.readFileSync(path.join(dir, "j-1.md"), "utf8");
  assert.match(text, /^state: superseded$/m);
  assert.match(text, /^rejected_at: 2026-10-25 09:30:00[+-]\d\d:\d\d$/m);
  assert.doesNotMatch(text, /^state: answered$/m);
  assert.match(text, /^- "2026-10-25 09:30 \(user: 確認箱で却下\)"$/m);
  assert.match(text, /- 「2026-10-25 09:30 \(確認箱\): 却下\(理由: もう解決済み: 前提が違う\)」/);
  assert.equal(readVaultDecisions(env).items.length, 0);
});

test("却下: コメントが空(空白だけ含む)なら拒否しノートは変わらない", () => {
  const dir = tmpDir();
  const file = path.join(dir, "j-1.md");
  fs.writeFileSync(file, NOTE("j-1", "open"));
  const before = fs.readFileSync(file, "utf8");
  const env = { TOPOS_CONFIRM_BOX_DECISION_NOTE_DIR: dir };
  for (const reason of ["", "  \n "]) {
    assert.throws(
      () =>
        answerVaultDecision(
          {
            key: "vault:j-1",
            chosenId: null,
            chosenLabel: null,
            reason,
            reject: true,
          },
          new Date(),
          env,
        ),
      /コメントが必要/,
    );
  }
  assert.equal(fs.readFileSync(file, "utf8"), before);
});

test("非同期版: 同期版と同じ集計を返し、バックアップ配下も拒否する", async () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, "j-1.md"), NOTE("j-1", "open"));
  fs.writeFileSync(path.join(dir, "j-2.md"), NOTE("j-2", "waiting_materials"));
  fs.writeFileSync(path.join(dir, "j-3.md"), NOTE("j-3", "answered"));
  const env = { TOPOS_CONFIRM_BOX_DECISION_NOTE_DIR: dir };
  const sync = readVaultDecisions(env);
  const asy = await readVaultDecisionsAsync(env);
  assert.equal(asy.error, null);
  assert.deepEqual(
    asy.items.map((i) => i.key),
    sync.items.map((i) => i.key),
  );
  assert.equal(asy.waiting, sync.waiting);
  assert.deepEqual(
    asy.decided.map((i) => i.key),
    sync.decided.map((i) => i.key),
  );
  const backup = await readVaultDecisionsAsync({
    TOPOS_CONFIRM_BOX_DECISION_NOTE_DIR: "/Users/x/Documents/Obsidian-Git/05_Projects/ユーザー判断",
  });
  assert.match(backup.error ?? "", /バックアップ/);
  assert.equal(backup.items.length, 0);
});

test("非同期版: 読めないノートが混ざっても例外なく skipped に数える", async () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, "j-1.md"), NOTE("j-1", "open"));
  fs.mkdirSync(path.join(dir, "j-2.md")); // 中身でない名前のもの
  const asy = await readVaultDecisionsAsync({ TOPOS_CONFIRM_BOX_DECISION_NOTE_DIR: dir });
  assert.equal(asy.error, null);
  assert.deepEqual(
    asy.items.map((i) => i.key),
    ["vault:j-1"],
  );
  assert.equal(asy.skipped.length, 1);
});

test("却下: すでに答え済みのノートは上書きしない", () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, "j-1.md"), NOTE("j-1", "answered"));
  assert.throws(
    () =>
      answerVaultDecision(
        {
          key: "vault:j-1",
          chosenId: null,
          chosenLabel: null,
          reason: "理由",
          reject: true,
        },
        new Date(),
        { TOPOS_CONFIRM_BOX_DECISION_NOTE_DIR: dir },
      ),
    /上書きしません|見つかりません/,
  );
});
