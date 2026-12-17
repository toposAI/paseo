import assert from "node:assert/strict";
import test from "node:test";

import type { SpawnProviderCandidateOut, SpawnProviderNowOut } from "./contract.js";
import {
  spawnProviderBillingCandidates,
  spawnProviderGroupLine,
  spawnProviderLine,
  spawnProviderNeedsConfirm,
  spawnProviderOptionText,
  spawnProviderReviewCandidates,
  spawnProviderReviewLine,
  spawnProviderUiLine,
} from "./spawn-provider.js";

function now(extra: Partial<SpawnProviderNowOut> = {}): SpawnProviderNowOut {
  return {
    candidate: "claude",
    provider: "claude",
    model: "claude-sonnet-5-5",
    thinking: "medium",
    reason: "",
    fallback: false,
    allowed: true,
    ...extra,
  };
}

function candidate(
  name: string,
  extra: Partial<SpawnProviderCandidateOut> = {},
): SpawnProviderCandidateOut {
  return {
    name,
    label: name,
    detail: "",
    metered: false,
    current: false,
    option_text: name,
    ...extra,
  };
}

test("1行目は python の語をそのまま出し、空なら読めないと出す", () => {
  assert.equal(spawnProviderLine("Claude(Sonnet 5.5)", now()), "Claude(Sonnet 5.5)");
  assert.equal(spawnProviderLine("", null), "子スレ: 読めない");
});

test("既定が飛ばされている・起動できないときは理由を添える", () => {
  assert.match(
    spawnProviderLine("OpenCodeGo", now({ fallback: true, reason: "週枠の目安線を超えた" })),
    /代わりの先\(週枠の目安線を超えた\)/,
  );
  assert.match(
    spawnProviderLine("Claude", now({ allowed: false, reason: "鍵が無い" })),
    /起動できない\(鍵が無い\)/,
  );
});

test("2グループ行は「子スレ+サブエージェント」「出口レビュー+日時点検」の形で出す", () => {
  assert.equal(
    spawnProviderGroupLine(
      "子スレ: Muse(Muse Ember 1.1 low)",
      "Ember 1.1 low(調べ物) / Ember 1.1 high(実装)",
    ),
    "子スレ+サブエージェント: Muse(Muse Ember 1.1 low) / Ember 1.1 low(調べ物) / Ember 1.1 high(実装)",
  );
  assert.equal(spawnProviderGroupLine("", null), "子スレ+サブエージェント: 読めない");
  assert.equal(spawnProviderReviewLine(null), null);
  assert.equal(
    spawnProviderReviewLine("出口レビュー Opus 5.5 medium / 日時点検 Fable 5.2 low"),
    "出口レビュー Opus 5.5 medium / 日時点検 Fable 5.2 low",
  );
  // 旧Python(名前なし)の間は前置する(版ずれ対策)。
  assert.equal(
    spawnProviderReviewLine("Opus 5.5 medium / Fable 5.2 low"),
    "出口レビュー+日時点検: Opus 5.5 medium / Fable 5.2 low",
  );
});

test("画面系が別の先なら2行目を出す", () => {
  assert.equal(spawnProviderUiLine(null), null);
  assert.equal(
    spawnProviderUiLine("OpenCodeGo(DeepSeek V4.1 Flash)"),
    "画面系: OpenCodeGo(DeepSeek V4.1 Flash)",
  );
});

test("従量の候補だけ一度確かめる(同じ候補をもう一度押したら通す)", () => {
  const rows = [candidate("claude"), candidate("opencodego", { metered: true })];
  assert.equal(spawnProviderNeedsConfirm(rows, "opencodego", null), true);
  assert.equal(spawnProviderNeedsConfirm(rows, "opencodego", "opencodego"), false);
  assert.equal(spawnProviderNeedsConfirm(rows, "claude", null), false);
  assert.equal(spawnProviderNeedsConfirm(rows, "unknown", null), false);
});

test("候補の行はいまの先に ✓ を、従量に印を付ける", () => {
  assert.equal(
    spawnProviderOptionText(candidate("claude", { label: "Claude", detail: "Sonnet 5.5" }), true),
    "Claude  ✓\nSonnet 5.5",
  );
  assert.equal(
    spawnProviderOptionText(
      candidate("opencodego", { label: "OpenCodeGo", detail: "DeepSeek", metered: true }),
      false,
    ),
    "OpenCodeGo  従量\nDeepSeek",
  );
  assert.equal(spawnProviderOptionText(candidate("fable"), false), "fable");
});

test("日時点検の候補は従量の確認なしで、いまの先に ✓ を付ける", () => {
  const rows = spawnProviderReviewCandidates([
    { name: "fable", label: "Fable 5.2 low", detail: "日時点検の担当", current: true },
    { name: "opus", label: "Opus 5.5 low", detail: "日時点検の担当", current: false },
  ]);
  assert.deepEqual(
    rows.map((r) => r.name),
    ["fable", "opus"],
  );
  assert.deepEqual(
    rows.map((r) => r.current),
    [true, false],
  );
  assert.match(rows[0].option_text, /Fable 5\.2 low\s+✓/);
  assert.equal(rows[1].option_text.includes("従量"), false);
  assert.deepEqual(spawnProviderReviewCandidates(null), []);
  assert.deepEqual(spawnProviderReviewCandidates(undefined), []);
});

test("課金候補はサブスク/Batchの2つで、いまの側に ✓ を付ける(読めないときはどちらにも付けない)", () => {
  const batch = spawnProviderBillingCandidates("batch");
  assert.deepEqual(
    batch.map((r) => r.name),
    ["subscription", "batch"],
  );
  assert.deepEqual(
    batch.map((r) => r.current),
    [false, true],
  );
  assert.match(batch[1].option_text, /Batch（一括処理）\s+✓/);
  // Batch は従量(Batchへの誤タップで従量にならないよう、画面が2度押しで確かめる)
  assert.deepEqual(
    batch.map((r) => r.metered),
    [false, true],
  );
  assert.match(batch[1].option_text, /従量/);
  const flat = spawnProviderBillingCandidates("subscription");
  assert.deepEqual(
    flat.map((r) => r.current),
    [true, false],
  );
  assert.match(flat[0].option_text, /サブスク（定額）\s+✓/);
  assert.deepEqual(
    spawnProviderBillingCandidates(null).map((r) => r.current),
    [false, false],
  );
  assert.deepEqual(
    spawnProviderBillingCandidates(undefined).map((r) => r.current),
    [false, false],
  );
});
