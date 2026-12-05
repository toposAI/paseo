import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  cachedSpawnProviderReader,
  decorateShow,
  parseJsonLine,
  resolveSpawnProviderReader,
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
    `import sys\nopen(${JSON.stringify(log)}, "a").write(repr(sys.argv[1:]) + "\\n")\nprint(${JSON.stringify(stdout)})\nsys.exit(${code})\n`,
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
  provider_line: "Claude(Sonnet 5.5)",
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
  assert.equal(s.line, "Claude(Sonnet 5.5)");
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
  assert.equal(shown.show?.line, "Claude(Sonnet 5.5)");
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
  assert.equal((await reader()).line, "line1");
  assert.equal((await reader()).line, "line1");
  reader.forget();
  assert.equal((await reader()).line, "line2");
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
  assert.equal((await after).line, "line2");
  release!();
  // 古い結果が「新しい時刻」でキャッシュされていないこと(されていたら下の読み取りが line1 になる)
  now = 60_000;
  assert.equal((await first).line, "line1");
  assert.equal((await reader()).line, "line3");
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
});
