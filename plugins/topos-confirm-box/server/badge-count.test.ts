import assert from "node:assert/strict";
import test from "node:test";
import {
  countOpen,
  isNotificationItem,
  judgmentBadgeCount,
  judgmentTabRows,
  type ConfirmBoxItem,
} from "../shared/contract.js";
import { countJudgmentCounted } from "../shared/judgment-open.js";
import { VAULT_DECISION_SOURCE } from "./vault-decisions.js";

/** Vault 判断ノートから作られた形の項目(`readVaultDecisions` と同じ出所・id・key)。 */
function vault(id: string, extra: Partial<ConfirmBoxItem> = {}): ConfirmBoxItem {
  return item(`pending:vault:${id}`, {
    kind: "pending",
    key: `vault:${id}`,
    source: VAULT_DECISION_SOURCE,
    ...extra,
  });
}

function item(id: string, extra: Partial<ConfirmBoxItem> = {}): ConfirmBoxItem {
  return {
    id,
    kind: "box",
    priority: "normal",
    subrank: 0,
    group: null,
    subject: id,
    summary: "",
    background: "",
    source: "t",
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
    ts: 1_700_000_000_000,
    ...extra,
  } as ConfirmBoxItem;
}

test("バッジの件数 = 判断タブの既定の一覧に出るカード数", () => {
  const items = [
    // Vault 判断ノート由来(ノート化された判断)
    vault("v1"),
    vault("v2", { priority: "blocking" }),
    vault("c", { state: "approved" }),
    item("d", { judgment: false }),
    item("e", { judgment: false, options: [{ id: "a", label: "x" }] as never }),
    item("p", { kind: "permit", judgment: false }),
    // 既読(人が箱で既読にした行)。判断窓口の open ではないので、バッジにも判断タブにも出さない
    vault("n", { state: "read" }),
    // ノート化されていない古い箱の判断行。中身が無い(本文も選択肢も無い)ので一覧に出さない
    item("stale", { key: "coord-j-6b02455-20261025" }),
  ];
  const rows = judgmentTabRows(items, { showDone: false, prio: null, newestFirst: false });
  // v1・v2・p の3件だけ(approved・read・印なし・中身の無い箱行は出さない)
  assert.equal(rows.length, 3);
  assert.equal(countOpen(items), rows.length, "バッジと一覧の数が一致する");
  assert.equal(judgmentBadgeCount(items), rows.length);
  assert.equal(countJudgmentCounted(items), 3, "窓口の N は従来どおり");
});

test("中身の無い箱の判断行は一覧にもバッジにも出さず、通知へは回さない(既読で閉じさせない)", () => {
  const blank = item("blank", { judgment: true, summary: "", background: "" });
  const items = [
    vault("open-1"),
    vault("open-2", { priority: "blocking" }),
    vault("approve", { state: "approved" }),
    vault("read-1", { state: "read" }),
    item("notice", { judgment: false, options: [] }),
    blank,
  ];
  const rows = judgmentTabRows(items, { showDone: false, prio: null, newestFirst: false });
  // 承認済み・既読・通知・中身の無い箱行を除いた2件
  assert.equal(rows.length, 2);
  assert.equal(countOpen(items), 2);
  assert.equal(
    rows.some((r) => r.id === "blank"),
    false,
    "本文も選択肢も無いカードは並べない",
  );
  // 判断のままなので通知タブには出ない。通知にすると ackReject が「既読」で閉じることを許し、
  // 誰も答えていない判断が黙って閉じる(index.server.ts の ackReject)。
  assert.equal(isNotificationItem(blank), false, "通知へ回さない(既読で閉じさせない)");
});

test("返事待ち・材料待ち・保留も、一覧に出る限りバッジに数える(数え漏らさない)", () => {
  const items = [
    vault("v1"),
    item("p", { kind: "permit", judgment: false }),
    item("box-judgment", { judgment: true, summary: "本文" }),
    item("box-options", { judgment: true, options: [{ id: "a", label: "x" }] as never }),
    item("box-hold", { judgment: true, summary: "本文", onHold: "材料待ち" }),
    item("blank", { judgment: true, summary: "", background: "" }),
    item("done", { judgment: true, summary: "本文", state: "approved" }),
  ];
  const rows = judgmentTabRows(items, { showDone: false, prio: null, newestFirst: false });
  assert.equal(rows.length, 5);
  assert.equal(countOpen(items), rows.length);
  assert.equal(judgmentBadgeCount(items), rows.length);
  // 窓口の N(onHold を除く Vault + permit)とは別物。バッジは一覧に合わせる。
  assert.equal(countJudgmentCounted(items), 2);
});
