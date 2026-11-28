/**
 * 窓口Bの「指示の一覧」を Python から引く係。呼び方・キャッシュ・読めないときの扱いだけを見る
 * (どの指示がどの状態かの判断は Python 側のテストで見る)。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  cachedWindowBRunner,
  resolveWindowBRunner,
  type WindowBRunner,
} from "./windowb-instructions.js";

/** 偽の python: 出力を固定し、渡された引数を argv.log へ書き出す。
 * 出力は `printf '%s' '<base64>' | base64 -d` で出して、本文の改行・引用符をそのまま通す。 */
function fakePython(body: string): { dir: string; log: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wb-"));
  const script = path.join(dir, "python3");
  const log = path.join(dir, "argv.log");
  const encoded = Buffer.from(body, "utf8").toString("base64");
  fs.writeFileSync(
    script,
    `#!/bin/sh\nfor a in "$@"; do printf '%s\\n' "$a"; done > ${JSON.stringify(log)}\nprintf '%s' ${encoded} | base64 -d\n`,
    { mode: 0o755 },
  );
  return { dir, log };
}

/** 偽のチェックアウト(中に antigravity/utils/window_b_instruction_panel.py がある形)。 */
function fakeCheckout(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wbco-"));
  fs.mkdirSync(path.join(dir, "antigravity", "utils"), { recursive: true });
  fs.writeFileSync(path.join(dir, "antigravity", "utils", "window_b_instruction_panel.py"), "");
  return dir;
}

const EMPTY = {
  generatedAt: 1,
  ledgerUpdatedAt: 0,
  total: 0,
  items: [],
  counts: {},
  alerts: 0,
  warns: 0,
  notices: [],
};

test("スクリプトが無ければ呼んだときに、探したパスつきで失敗する(起動時に固定しない)", async () => {
  const runner = resolveWindowBRunner({ TOPOS_CONFIRM_BOX_JUDGMENT_CLI_DIR: "/nonexistent" });
  await assert.rejects(
    () => runner(40),
    /スクリプトがありません\(\/nonexistent\/antigravity\/utils\/window_b_instruction_panel\.py\)/,
  );
});

test("--limit を渡し、最後の行の JSON を読む(前に警告が出ても壊れない)", async () => {
  const checkout = fakeCheckout();
  const py = fakePython(`warning: something\n${JSON.stringify(EMPTY)}\n# end`);
  const runner = resolveWindowBRunner({
    TOPOS_CONFIRM_BOX_JUDGMENT_CLI_DIR: checkout,
    TOPOS_WINDOWB_PANEL_PYTHON: path.join(py.dir, "python3"),
  });
  assert.deepEqual(await runner(40), EMPTY);
  const argv = fs.readFileSync(py.log, "utf8").trim().split("\n");
  // 1つ目は流すスクリプト(チェックアウト側)、そのあとが引数
  assert.equal(
    argv[0],
    path.join(checkout, "antigravity", "utils", "window_b_instruction_panel.py"),
  );
  assert.deepEqual(argv.slice(1), ["--limit", "40"]);
});

test("読めない出力は失敗として投げる(0件に丸めない)", async () => {
  const checkout = fakeCheckout();
  const py = fakePython("not json");
  const runner = resolveWindowBRunner({
    TOPOS_CONFIRM_BOX_JUDGMENT_CLI_DIR: checkout,
    TOPOS_WINDOWB_PANEL_PYTHON: path.join(py.dir, "python3"),
  });
  await assert.rejects(() => runner(40));
});

test("読む元が同じ間は python を起こさない。変わったら前回をすぐ返し、裏で取り直す", async () => {
  let calls = 0;
  let clock = 1_000;
  let stamp = "a";
  const runner: WindowBRunner = async () => {
    calls += 1;
    return { ...EMPTY, total: calls };
  };
  const cached = cachedWindowBRunner(runner, {
    stamp: async () => stamp,
    maxAgeMs: 120_000,
    now: () => clock,
  });
  const [a, b] = await Promise.all([cached(40), cached(40)]);
  assert.equal(a.total, 1);
  assert.equal(b.total, 1);
  clock += 60_000;
  assert.equal((await cached(40)).total, 1);
  assert.equal(calls, 1);
  stamp = "b";
  assert.equal((await cached(40)).total, 1, "前回の内容がすぐ返る");
  await new Promise((r) => setImmediate(r));
  assert.equal((await cached(40)).total, 2);
  assert.equal(calls, 2);
  cached.invalidate();
  assert.equal((await cached(40)).total, 3, "書き込みの後は古い控えを出さない");
  assert.equal((await cached(10)).total, 4);
});

test("結果の控えはファイルに残り、作り直した後も前回の内容がすぐ返る", async () => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "windowb-cache-"));
  const first = cachedWindowBRunner(async () => ({ ...EMPTY, total: 7 }), {
    stamp: async () => "a",
    cacheDir,
  });
  await first(40);
  for (
    let i = 0;
    i < 100 && !fs.existsSync(path.join(cacheDir, "windowb_instructions_40.json"));
    i++
  )
    await new Promise((r) => setTimeout(r, 10));
  const second = cachedWindowBRunner(() => new Promise(() => {}), {
    stamp: async () => "b",
    cacheDir,
  });
  assert.equal((await second(40)).total, 7);
});
