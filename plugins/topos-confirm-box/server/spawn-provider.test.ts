import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  cachedSpawnProviderReader,
  decorateShow,
  parseJsonLine,
  resolveSpawnProviderBillingSetter,
  resolveSpawnProviderReader,
  resolveSpawnProviderReviewSetter,
  resolveSpawnProviderScript,
  resolveSpawnProviderSetter,
} from "./spawn-provider.js";

/** 本物の python の代わりに動く偽のスクリプト(引数と終了コードだけ確かめる)。 */
function fakeCheckout(stdout: string, code = 0): { env: NodeJS.ProcessEnv; log: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "spawn-provider-"));
  fs.mkdirSync(path.join(dir, "scripts"));
  const log = path.join(dir, "args.log");
  fs.writeFileSync(
    path.join(dir, "scripts", "child_provider_mode.py"),
    `import os, sys\nopen(${JSON.stringify(log)}, "a").write(repr(sys.argv[1:]) + "\\n" + os.environ.get("SPAWN_PROVIDER_TEST_MARKER", "") + "\\n")\nprint(${JSON.stringify(stdout)})\nsys.exit(${code})\n`,
  );
  return {
    env: {
      TOPOS_CONFIRM_BOX_JUDGMENT_CLI_DIR: dir,
      TOPOS_WINDOWB_PANEL_PYTHON: "/usr/bin/python3",
    },
    log,
  };
}

const SHOW = {
  ok: true,
  provider_line: "子スレ: Claude(Sonnet 5.5)",
  subagent_line: "Ember 1.1 low(調べ物) / Ember 1.1 high(実装)",
  review_line: "出口レビュー Opus 5.5 medium / 日時点検 Fable 5.2 low",
  review_candidates: [
    { name: "fable", label: "Fable 5.2 low", detail: "日時点検の担当", current: true },
    { name: "opus", label: "Opus 5.5 low", detail: "日時点検の担当", current: false },
  ],
  now: {
    candidate: "claude",
    provider: "claude",
    model: "m",
    thinking: "medium",
    reason: "",
    fallback: false,
    allowed: true,
  },
  ui_line: null,
  candidates: [
    { name: "claude", label: "Claude", detail: "Sonnet 5.5", billing: "flat", current: true },
    {
      name: "opencodego",
      label: "OpenCodeGo",
      detail: "DeepSeek",
      billing: "metered",
      current: false,
    },
  ],
};

test("show は CLI を呼び、画面がそのまま描ける形へ直す", async () => {
  const { env, log } = fakeCheckout(`warning: なにか\n${JSON.stringify(SHOW)}`);
  const s = await resolveSpawnProviderReader(env)();
  assert.equal(s.ok, true);
  assert.equal(
    s.line,
    "子スレ+サブエージェント: Claude(Sonnet 5.5) / Ember 1.1 low(調べ物) / Ember 1.1 high(実装)",
  );
  assert.equal(s.review_line, "出口レビュー Opus 5.5 medium / 日時点検 Fable 5.2 low");
  assert.deepEqual(
    s.review_candidates.map((c) => c.name),
    ["fable", "opus"],
  );
  assert.deepEqual(
    s.review_candidates.map((c) => c.current),
    [true, false],
  );
  assert.match(s.review_candidates[0].option_text, /Fable 5\.2 low\s+✓/);
  assert.deepEqual(
    s.candidates.map((c) => c.option_text),
    ["Claude  ✓\nSonnet 5.5", "OpenCodeGo  従量\nDeepSeek"],
  );
  assert.match(fs.readFileSync(log, "utf8"), /'show', '--json'/);
});

test("set は従量の確認を引数へ渡し、終了3でも結果と切り替え後の姿を返す", async () => {
  const { env, log } = fakeCheckout(
    JSON.stringify({ ok: false, error: "実際に立つのは opencodego のまま" }),
    3,
  );
  const read = async () => decorateShow(SHOW);
  const shown = await resolveSpawnProviderSetter(
    read,
    env,
  )({ name: "claude", confirm_metered: true });
  assert.match(fs.readFileSync(log, "utf8"), /'set', 'claude', '--json', '--confirm-metered'/);
  assert.equal(shown.ok, false);
  assert.equal(shown.code, 3);
  assert.equal(shown.tone, "error");
  assert.match(shown.message, /実際に立つのは opencodego のまま/);
  assert.equal(
    shown.show?.line,
    "子スレ+サブエージェント: Claude(Sonnet 5.5) / Ember 1.1 low(調べ物) / Ember 1.1 high(実装)",
  );
});

test("スクリプトが無ければ読めない理由付きで返し、set も受け付けない", async () => {
  const env: NodeJS.ProcessEnv = {
    TOPOS_CONFIRM_BOX_JUDGMENT_CLI_DIR: os.tmpdir(),
    TOPOS_WINDOWB_PANEL_PYTHON: "/usr/bin/python3",
  };
  const s = await resolveSpawnProviderReader(env)();
  assert.equal(s.ok, false);
  assert.match(s.error ?? "", /スクリプトがありません/);
  const out = await resolveSpawnProviderSetter(
    async () => s,
    env,
  )({ name: "claude", confirm_metered: false });
  assert.equal(out.code, 2);
});

test("キャッシュは同じ結果を返し、forget で読み直す", async () => {
  let calls = 0;
  const reader = cachedSpawnProviderReader(async () => {
    calls += 1;
    return decorateShow({ ...SHOW, provider_line: `line${calls}` });
  });
  assert.equal(
    (await reader()).line,
    "子スレ+サブエージェント: line1 / Ember 1.1 low(調べ物) / Ember 1.1 high(実装)",
  );
  assert.equal(
    (await reader()).line,
    "子スレ+サブエージェント: line1 / Ember 1.1 low(調べ物) / Ember 1.1 high(実装)",
  );
  reader.forget();
  assert.equal(
    (await reader()).line,
    "子スレ+サブエージェント: line2 / Ember 1.1 low(調べ物) / Ember 1.1 high(実装)",
  );
});

test("forget 中に走っていた読み取りはキャッシュへ書かない(切り替え直後に古い先を出さない)", async () => {
  let calls = 0;
  let release: (() => void) | null = null;
  let now = 0;
  const reader = cachedSpawnProviderReader(
    async () => {
      calls += 1;
      const n = calls;
      if (n === 1)
        await new Promise<void>((r) => {
          release = r;
        });
      return decorateShow({ ...SHOW, provider_line: `line${n}` });
    },
    () => now,
  );
  now = 1;
  const first = reader(); // 切り替え前の読み取り(まだ返らない)
  reader.forget(); // 切り替え(set)が入った
  const after = reader(); // 切り替え後の読み取り
  assert.equal(
    (await after).line,
    "子スレ+サブエージェント: line2 / Ember 1.1 low(調べ物) / Ember 1.1 high(実装)",
  );
  release!();
  // 古い結果が「新しい時刻」でキャッシュされていないこと(されていたら下の読み取りが line1 になる)
  now = 60_000;
  assert.equal(
    (await first).line,
    "子スレ+サブエージェント: line1 / Ember 1.1 low(調べ物) / Ember 1.1 high(実装)",
  );
  assert.equal(
    (await reader()).line,
    "子スレ+サブエージェント: line3 / Ember 1.1 low(調べ物) / Ember 1.1 high(実装)",
  );
});

test("ok:true でも終了3なら成功にしない(実際に立つ先の食い違いを画面に出す)", async () => {
  const { env } = fakeCheckout(
    JSON.stringify({ ok: true, error: "実際に立つのは opencodego のまま" }),
    3,
  );
  const out = await resolveSpawnProviderSetter(
    async () => decorateShow(SHOW),
    env,
  )({
    name: "claude",
    confirm_metered: false,
  });
  assert.equal(out.ok, false);
  assert.equal(out.tone, "error");
  assert.match(out.message, /切り替えたが、実際に立つ先が食い違う/);
});

test("JSON の無い出力は例外", () => {
  assert.throws(() => parseJsonLine("Traceback ..."), /no JSON line/);
});

test("解決に使った env を子プロセスへ渡す(env と食い違わない)", async () => {
  const { env, log } = fakeCheckout(JSON.stringify(SHOW));
  await resolveSpawnProviderReader({ ...env, SPAWN_PROVIDER_TEST_MARKER: "marker-xyz" })();
  assert.match(fs.readFileSync(log, "utf8"), /marker-xyz/);
});

test("set の直後はキャッシュを捨てて読み直す(切り替え前の姿を返さない)", async () => {
  const { env } = fakeCheckout(
    JSON.stringify({ ok: true, provider_line: "子スレ: Claude(Sonnet 5.5)" }),
  );
  let calls = 0;
  const reader = cachedSpawnProviderReader(async () => {
    calls += 1;
    return decorateShow({ ...SHOW, provider_line: `line${calls}` });
  });
  // 切り替え前にキャッシュへ姿を入れておく(line1)。
  assert.match((await reader()).line, /line1/);
  const out = await resolveSpawnProviderSetter(
    reader,
    env,
  )({
    name: "claude",
    confirm_metered: false,
  });
  assert.equal(out.ok, true);
  // forget されずキャッシュから返っていたら line1 のままになる。
  assert.match(out.show?.line ?? "", /line2/);
});

test("出口レビューと日時点検の Batch/サブスク行を落とさず画面へ渡す", () => {
  const out = decorateShow({
    ok: true,
    review_billing_line: "出口レビュー: Batch（一括処理）",
    daily_billing_line: "日時点検: サブスク（定額）",
  });
  assert.equal(out.review_billing_line, "出口レビュー: Batch（一括処理）");
  assert.equal(out.daily_billing_line, "日時点検: サブスク（定額）");
  const bare = decorateShow({ ok: true });
  assert.equal(bare.review_billing_line, undefined);
  assert.equal(bare.daily_billing_line, undefined);
});

test("場所は確認箱と同じ環境変数から決める", () => {
  const { script, python } = resolveSpawnProviderScript({
    TOPOS_CONFIRM_BOX_JUDGMENT_CLI_DIR: "/c",
    TOPOS_WINDOWB_PANEL_PYTHON: "/p",
  });
  assert.equal(script, "/c/scripts/child_provider_mode.py");
  assert.equal(python, "/p");
});

test("走行中の内訳と食い違いの本数をそのまま画面へ渡す", () => {
  const out = decorateShow({
    ok: true,
    running: { line: "⚠ 走行中: Go 2(設定と違う先 2)", mismatch: 2 },
  });
  assert.deepEqual(out.running, { line: "⚠ 走行中: Go 2(設定と違う先 2)", mismatch: 2 });
  assert.equal(decorateShow({ ok: true }).running, undefined);
  const st = decorateShow({
    ok: true,
    status: { line: "全体停止中(〜12/17 00:00) / Qwen4(8897): 停止", alert: true },
  });
  assert.deepEqual(st.status, {
    line: "全体停止中(〜12/17 00:00) / Qwen4(8897): 停止",
    alert: true,
  });
  assert.equal(decorateShow({ ok: true }).status, undefined);
});

test("review-set は review-set opus --commit --json を呼び、切り替え後の姿を返す", async () => {
  const { env, log } = fakeCheckout(JSON.stringify({ ok: true }));
  const after = {
    ...SHOW,
    review_line: "出口レビュー Opus 5.5 medium / 日時点検 Opus 5.5 low",
    review_candidates: [
      { name: "fable", label: "Fable 5.2 low", detail: "日時点検の担当", current: false },
      { name: "opus", label: "Opus 5.5 low", detail: "日時点検の担当", current: true },
    ],
  };
  const out = await resolveSpawnProviderReviewSetter(
    async () => decorateShow(after),
    env,
  )({
    name: "opus",
  });
  assert.match(fs.readFileSync(log, "utf8"), /'review-set', 'opus', '--commit', '--json'/);
  assert.equal(out.ok, true);
  assert.equal(out.message, "日時点検: Opus 5.5 low");
  assert.equal(out.show?.review_candidates.find((c) => c.current)?.name, "opus");
  assert.equal(out.show?.review_line, "出口レビュー Opus 5.5 medium / 日時点検 Opus 5.5 low");
});

test("review-set の終了3でも成功にせず、切り替え後の姿を返す", async () => {
  const { env } = fakeCheckout(JSON.stringify({ ok: true, error: "食い違う" }), 3);
  const out = await resolveSpawnProviderReviewSetter(
    async () => decorateShow(SHOW),
    env,
  )({
    name: "opus",
  });
  assert.equal(out.ok, false);
  assert.equal(out.code, 3);
  assert.equal(out.tone, "error");
  assert.match(out.message, /食い違う/);
  assert.equal(out.show?.review_candidates.find((c) => c.current)?.name, "fable");
});

test("課金の現在値から切替候補(server が作る)を作り、読めないときは ✓ 無しで渡す", () => {
  const out = decorateShow({
    ok: true,
    review_billing_current: "batch",
    daily_billing_current: "subscription",
  });
  assert.equal(out.review_billing_current, "batch");
  assert.equal(out.daily_billing_current, "subscription");
  assert.deepEqual(
    out.review_billing_candidates?.map((c) => c.current),
    [false, true],
  );
  assert.deepEqual(
    out.daily_billing_candidates?.map((c) => c.current),
    [true, false],
  );
  // Batch は従量として2度押し確認に回る(metered=true が画面へ渡る)
  assert.deepEqual(
    out.review_billing_candidates?.map((c) => c.metered),
    [false, true],
  );
  const unreadable = decorateShow({
    ok: true,
    review_billing_current: null,
    daily_billing_current: null,
  });
  assert.deepEqual(
    unreadable.review_billing_candidates?.map((c) => c.current),
    [false, false],
  );
  const bare = decorateShow({ ok: true });
  assert.equal(bare.review_billing_candidates, undefined);
  assert.equal(bare.daily_billing_candidates, undefined);
});

test("billing-set は billing-set review subscription --json を呼び、切り替え後の行を返す", async () => {
  const { env, log } = fakeCheckout(JSON.stringify({ ok: true }));
  const after = {
    ...SHOW,
    review_billing_line: "出口レビュー: サブスク（定額）",
    review_billing_current: "subscription",
    daily_billing_current: "batch",
  };
  const out = await resolveSpawnProviderBillingSetter(
    async () => decorateShow(after),
    env,
  )({
    target: "review",
    name: "subscription",
  });
  assert.match(fs.readFileSync(log, "utf8"), /'billing-set', 'review', 'subscription', '--json'/);
  assert.equal(out.ok, true);
  assert.equal(out.message, "出口レビュー: サブスク（定額）");
  assert.equal(out.show?.review_billing_candidates?.find((c) => c.current)?.name, "subscription");
});

test("billing-set の終了3でも成功にしない", async () => {
  const { env } = fakeCheckout(JSON.stringify({ ok: true, error: "食い違う" }), 3);
  const out = await resolveSpawnProviderBillingSetter(
    async () => decorateShow(SHOW),
    env,
  )({
    target: "daily",
    name: "batch",
  });
  assert.equal(out.ok, false);
  assert.equal(out.code, 3);
  assert.match(out.message, /切り替えできず: 食い違う/);
});
