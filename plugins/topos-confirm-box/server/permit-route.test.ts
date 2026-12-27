/**
 * 承認待ちの振り分け(確認箱に出さず総司令塔の受け箱へ)。
 *
 * 試験の芯は2つ(依頼文の完了条件):
 * 1. `kind:"tool"` の普通の承認待ち(Bash 等)は隠す = 確認箱の一覧から消える
 * 2. `user_only_reason()` に当たる要求(`rm -rf`・`.env` など)と質問は隠さない = 箱に残る
 *
 * Python を実際に起こす経路(`resolvePermitRouter`)は、ToposAI 側の実物
 * `scripts/permit_box_router.py` を一時の state で呼んで確かめる。無い環境では飛ばす
 * (プラグイン単体の試験を他所のチェックアウトに依存させない)。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  cachedPermitRouter,
  filterCoordinatorPermits,
  permitKey,
  resolvePermitRouter,
  type PermitAgentInput,
  type PermitHideResult,
} from "./permit-route.js";

const AGENT: PermitAgentInput = {
  id: "agent-1",
  title: "試験スレ",
  cwd: "/tmp/worktree",
  pending: [
    { id: "perm-ok", kind: "tool", name: "Bash", input: { command: "git status" } },
    { id: "perm-rm", kind: "tool", name: "Bash", input: { command: "rm -rf /Users/user/x" } },
    { id: "perm-env", kind: "tool", name: "Bash", input: { command: "cat .env" } },
    { id: "perm-sandbox", kind: "tool", name: "Bash", input: { command: "ls" }, sandboxOff: true },
    { id: "perm-q", kind: "question", name: "AskUserQuestion", input: { questions: [] } },
  ],
};

const item = (id: string) => ({ id, agentId: "agent-1" });

test("隠す集合に入った承認待ちだけが一覧から消える(質問・例外は残る)", () => {
  const items = AGENT.pending.map((p) => item(`permit:agent-1:${String(p.id)}`));
  const hidden = new Set([permitKey("agent-1", "perm-ok")]);
  const left = filterCoordinatorPermits(items, hidden);
  assert.deepEqual(
    left.map((i) => i.id),
    [
      "permit:agent-1:perm-rm",
      "permit:agent-1:perm-env",
      "permit:agent-1:perm-sandbox",
      "permit:agent-1:perm-q",
    ],
  );
});

test("隠す集合が空・null・別スレなら何も消さない(判定できないものを消さない)", () => {
  const items = [item("permit:agent-1:perm-ok"), { id: "box-1" }];
  assert.equal(filterCoordinatorPermits(items, null).length, 2);
  assert.equal(filterCoordinatorPermits(items, new Set()).length, 2);
  assert.equal(
    filterCoordinatorPermits(items, new Set([permitKey("agent-2", "perm-ok")])).length,
    2,
  );
});

test("承認待ち以外の項目(permit: 以外のID)は触らない", () => {
  const items = [{ id: "box:何か:1" }, { id: "permit:x" }];
  assert.equal(filterCoordinatorPermits(items, new Set([permitKey("x", "y")])).length, 2);
});

test("判定の短時間控え: 同じ集合では引き直さず、集合が変われば引き直す", async () => {
  let calls = 0;
  const runner = async (agents: PermitAgentInput[]): Promise<PermitHideResult> => {
    calls += 1;
    return {
      hide: new Set(agents.flatMap((a) => a.pending.map((p) => permitKey(a.id, String(p.id))))),
      detail: "",
      ok: true,
    };
  };
  let now = 1_000;
  const run = cachedPermitRouter(runner, 5_000, () => now)!;
  const first = await run([AGENT]);
  assert.equal(calls, 1);
  assert.equal(first.hide.size, AGENT.pending.length);
  await run([AGENT]);
  assert.equal(calls, 1, "同じ集合は控えを使う");
  now += 6_000;
  await run([AGENT]);
  assert.equal(calls, 2, "5秒を過ぎたら引き直す");
  await run([{ ...AGENT, pending: AGENT.pending.slice(0, 1) }]);
  assert.equal(calls, 3, "集合が変わったら引き直す");
});

/** ToposAI 側の実物が無ければ飛ばす(プラグイン単体の試験を他所に依存させない)。 */
function pythonCheckout(): string | null {
  const dir =
    process.env.TOPOS_CONFIRM_BOX_PERMIT_TEST_CLI_DIR?.trim() ||
    path.join(os.homedir(), "repos", "ToposAI-Mini-Project");
  return fs.existsSync(path.join(dir, "scripts", "permit_box_router.py")) ? dir : null;
}

test("版の合わない出力・版の無い出力は何も隠さない(全件箱に出す)", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "permit-route-v-"));
  fs.mkdirSync(path.join(tmp, "scripts"), { recursive: true });
  fs.writeFileSync(
    path.join(tmp, "scripts", "permit_box_router.py"),
    'import sys; sys.stdin.read(); print(\'{"hide": ["agent-1:perm-ok"]}\')',
  );
  const saved = { ...process.env };
  process.env.TOPOS_CONFIRM_BOX_PERMIT_CLI_DIR = tmp;
  process.env.TOPOS_CONFIRM_BOX_PERMIT_PYTHON =
    process.env.TOPOS_CONFIRM_BOX_PERMIT_TEST_PYTHON?.trim() ||
    "/Library/Developer/CommandLineTools/usr/bin/python3";
  try {
    const run = resolvePermitRouter()!;
    assert.ok(run);
    const got = await run([AGENT]);
    assert.equal(got.hide.size, 0, "版が無い出力は無視する");
  } finally {
    process.env = saved;
  }
});

test("実物の permit_box_router.py: Bash は隠し、user_only_reason() 該当と質問は箱に残す", async (t) => {
  const dir = pythonCheckout();
  const python =
    process.env.TOPOS_CONFIRM_BOX_PERMIT_TEST_PYTHON?.trim() ||
    "/Library/Developer/CommandLineTools/usr/bin/python3";
  if (!dir || !fs.existsSync(python)) {
    t.skip("ToposAI のチェックアウト / python が無い");
    return;
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "permit-route-"));
  // 振り分けは子スレ登録簿を見る。一時のチェックアウトに実物の台本と utils を写し
  // (symlink)、登録簿だけ差し替える(本物の登録簿に試験用のスレを載せない)。
  const checkout = path.join(tmp, "checkout");
  fs.mkdirSync(path.join(checkout, "scripts"), { recursive: true });
  fs.copyFileSync(
    path.join(dir, "scripts", "permit_box_router.py"),
    path.join(checkout, "scripts", "permit_box_router.py"),
  );
  const utils = path.join(checkout, "antigravity", "utils");
  fs.mkdirSync(utils, { recursive: true });
  for (const f of fs.readdirSync(path.join(dir, "antigravity", "utils"))) {
    if (!f.endsWith(".py") || f === "child_thread_registry.py") continue;
    fs.symlinkSync(path.join(dir, "antigravity", "utils", f), path.join(utils, f));
  }
  fs.writeFileSync(
    path.join(utils, "child_thread_registry.py"),
    [
      "def find_thread(aid):",
      "    return {'agent_id': aid, 'parent_agent_id': 'agent-coordinator'} if aid == 'agent-1' else None",
      "",
      "def is_coordinator_id(aid):",
      "    return aid == 'agent-coordinator'",
      "",
    ].join("\n"),
  );
  // 役の登録も一時へ隔離する(2026-12-22 の decidable 導入後の前提を明示する)。
  // 宛先(total_commander)はこの試験では「打てる役」にするため、統一の付け替えなしで
  // backoffice/coordinator_id に宛先専用のIDを置く。役のIDは Python 側の試験
  // (scripts/test_permit_box_router.py の env フィクスチャ・
  // test_decidable_destination_keeps_permit_lines)と同じ形・同じファイルに置く。
  // 隔離しないと本物の役登録(統一中・子司令塔宛て)を読んで decidable=False になり、
  // 許可の行が出なくなる(2026-12-28 ui-062f04c341 で特定)。
  // PASEO_HOME も一時へ向け、本物の記録の走査(1 glob 約0.025秒×数百回)を避ける。
  const toposState = path.join(tmp, "topos_state");
  const writeRole = (parts: string[], aid: string) => {
    const file = path.join(toposState, ...parts);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, aid);
  };
  writeRole(["judgment_window", "child_coordinator.id"], "a0a0a0a0-1111-2222-3333-444444444444");
  writeRole(["judgment_window", "windows", "B.id"], "dd433f11-5201-40f8-b873-c3fbd752fe65");
  writeRole(["judgment_window", "fable_window.id"], "f0f0f0f0-1111-2222-3333-444444444444");
  // 宛先(total_commander)は付け替えなしでこのIDに解決され、門の対象の役とは一致しない。
  writeRole(["backoffice", "coordinator_id"], "b0b0b0b0-1111-2222-3333-444444444444");
  const unifyCfg = path.join(tmp, "role_unification.json");
  fs.writeFileSync(unifyCfg, JSON.stringify({ enabled: true, redirect: {} }));
  // 受け箱の設定(NOTIFY_DIGEST_CONFIG)も一時へ。既定の設定ファイル(.claude/notify_digest.json)は
  // 統一中の本物の設定を読み、escalate_dest_id_file が旧総司令塔ファイルから統一先へ
  // 差し替わるため、宛先が子司令塔の本物のIDへ落ちてしまう(2026-12-28 で特定)。
  // 空の設定にすると既定値のままとなり、フォールバック先は一時置き場の backoffice/coordinator_id。
  const digestCfg = path.join(tmp, "notify_digest.json");
  fs.writeFileSync(digestCfg, "{}");
  // 子どもに渡す環境は `env` 引数でだけ組み立てる(プロセスの環境を書き換えると
  // 並行して走る別の試験へ漏れ、この試験の受け箱の場所が入れ替わる)。
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    COORDINATOR_WAKEUP_STATE_DIR: tmp,
    TOPOS_NOTIFY_DIGEST_DIR: path.join(tmp, "digest"),
    TOPOSAI_STATE_DIR: toposState,
    PASEO_HOME: path.join(tmp, "paseo"),
    ROLE_UNIFICATION_CONFIG: unifyCfg,
    NOTIFY_DIGEST_CONFIG: digestCfg,
    TOPOS_CONFIRM_BOX_PERMIT_CLI_DIR: checkout,
    TOPOS_CONFIRM_BOX_PERMIT_PYTHON: python,
  };
  delete env.PERMIT_BOX_ROUTER_OFF;
  {
    const run = resolvePermitRouter(env)!;
    assert.ok(run, "実物のスクリプトを解決できる");
    const got = await run([AGENT]);
    assert.equal(got.ok, true);
    // 総司令塔の判断へ回すのは普通の Bash だけ
    assert.deepEqual([...got.hide], [permitKey("agent-1", "perm-ok")]);
    // 受け箱へ1件入っている(要求IDと実行コマンドが本文にある)
    const spool = path.join(tmp, "digest");
    const bodies = fs
      .readdirSync(spool)
      .filter((f) => f.endsWith(".jsonl"))
      .map((f) => fs.readFileSync(path.join(spool, f), "utf8"))
      .join("");
    assert.match(bodies, /perm-ok/);
    assert.match(bodies, /paseo-fixed permit allow agent-1 perm-ok/);
    // 箱に残した要求は「止まり」の知らせとして別件で届く(2026-12-24)。許可の行は出ない。
    // (旧期待は知らせ自体を禁じていたが、振り分けの仕様変更で知らせが増えたため前提を更新)
    assert.doesNotMatch(bodies, /paseo-fixed permit allow agent-1 perm-(rm|env|q)/);
    assert.doesNotMatch(bodies, /paseo-fixed permit deny agent-1 perm-(rm|env|q)/);
    // 2回目は同じ要求で二重投函しない
    const again = await run([AGENT]);
    assert.deepEqual([...again.hide], [permitKey("agent-1", "perm-ok")]);
    const count = (bodies2: string) => (bodies2.match(/"perm-ok"/g) ?? []).length;
    const after = fs
      .readdirSync(spool)
      .filter((f) => f.endsWith(".jsonl"))
      .map((f) => fs.readFileSync(path.join(spool, f), "utf8"))
      .join("");
    assert.equal(count(after), count(bodies), "同じ要求IDの投函は1回だけ");
  }
});
