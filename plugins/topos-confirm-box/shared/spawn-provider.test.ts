import assert from "node:assert/strict";
import test from "node:test";

import type { SpawnProviderCandidateOut, SpawnProviderNowOut } from "./contract.js";
import {
  spawnProviderLine,
  spawnProviderNeedsConfirm,
  spawnProviderOptionText,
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
    "Claude(Sonnet 5.5)  ✓",
  );
  assert.equal(
    spawnProviderOptionText(
      candidate("opencodego", { label: "OpenCodeGo", detail: "DeepSeek", metered: true }),
      false,
    ),
    "OpenCodeGo(DeepSeek)  従量",
  );
  assert.equal(spawnProviderOptionText(candidate("fable"), false), "fable");
});
