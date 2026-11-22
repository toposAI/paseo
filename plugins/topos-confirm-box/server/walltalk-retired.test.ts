/**
 * 束ねJ-1(2026-11-22): 手動でアーカイブした壁打ち(引退の印 `W<N>.retired`)は確認箱から開かない。
 *
 * ユーザー報告「壁打ちスレを手動でアーカイブしたやつ。復活してくる。中身のない壁打ち1とか」。
 * 開く操作(=①の refresh/unarchive 側)で印を見て何もしないことを試験する。
 * 置き場は `TOPOS_JUDGMENT_WINDOW_DIR` と `PASEO_HOME` で一時ディレクトリへ逃がす(本物に触れない)。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { openThreadInPane, RETIRED_NOTICE } from "../client/open-pane-thread.js";
import type { AgentRead } from "../client/open-pane-thread.js";
import { isRetiredFromFacts, sameAgent } from "../client/retired-walltalk.js";
import { isArchived, isRetiredWalltalk, paseoHome, walltalkKeyOf } from "./walltalk-retired.js";

const WID = "aaaa1111-2222-4333-8444-555566667777";
const serverId = "srv"; // readAgent を必ず注入する(実デーモンへは触らない)

const live = (id: string): AgentRead => ({ id, archivedAt: null, status: "idle" });

interface Fixture {
  root: string;
  home: string;
}

/** 一時の judgment_window と Paseo の記録を作る。 */
function makeFixture(opts: {
  marker?: "match" | "stale" | null;
  archived?: boolean | null;
}): Fixture {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "walltalk-retired-"));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "paseo-home-"));
  const windows = path.join(root, "windows");
  fs.mkdirSync(windows);
  fs.writeFileSync(path.join(windows, "W1.id"), WID + "\n");
  fs.writeFileSync(path.join(windows, "B.id"), "bbbbbbbb-0000-4000-8000-000000000000\n");
  if (opts.marker === "match") {
    fs.writeFileSync(
      path.join(windows, "W1.retired"),
      `key: W1\nagent: ${WID}\nreason: user archived\n`,
    );
  } else if (opts.marker === "stale") {
    fs.writeFileSync(
      path.join(windows, "W1.retired"),
      "key: W1\nagent: eeeeeeee-0000-4000-8000-000000000000\n",
    );
  }
  if (opts.archived !== undefined && opts.archived !== null) {
    fs.mkdirSync(path.join(home, "agents", "local"), { recursive: true });
    fs.writeFileSync(
      path.join(home, "agents", "local", `${WID}.json`),
      JSON.stringify({ archivedAt: opts.archived ? "2026-11-22T00:00:00Z" : null }),
    );
  }
  return { root, home };
}

async function withFixture<T>(fx: Fixture, fn: () => Promise<T> | T): Promise<T> {
  const prevRoot = process.env.TOPOS_JUDGMENT_WINDOW_DIR;
  const prevHome = process.env.PASEO_HOME;
  process.env.TOPOS_JUDGMENT_WINDOW_DIR = fx.root;
  process.env.PASEO_HOME = fx.home;
  try {
    return await fn();
  } finally {
    if (prevRoot === undefined) delete process.env.TOPOS_JUDGMENT_WINDOW_DIR;
    else process.env.TOPOS_JUDGMENT_WINDOW_DIR = prevRoot;
    if (prevHome === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = prevHome;
    fs.rmSync(fx.root, { recursive: true, force: true });
    fs.rmSync(fx.home, { recursive: true, force: true });
  }
}

const retiring = () => Promise.resolve(true);

test("印の読み: 登録ID(全体・短縮)から W1 を引き、印の有無を返す", async () => {
  await withFixture(makeFixture({ marker: "match" }), () => {
    assert.equal(walltalkKeyOf(WID), "W1");
    assert.equal(walltalkKeyOf(WID.slice(0, 8)), "W1");
    assert.equal(
      walltalkKeyOf("bbbbbbbb-0000-4000-8000-000000000000"),
      null,
      "窓口Bは壁打ちではない",
    );
    assert.equal(isRetiredWalltalk(WID), true);
  });
  await withFixture(makeFixture({ marker: null, archived: false }), () => {
    assert.equal(isRetiredWalltalk(WID), false);
  });
});

test("読めない値では止めない(登録IDの形が違う・記録が無い・古い印の相手が別ID)", async () => {
  // 登録IDの形が違う → 壁打ちとして引けない → 止めない(印があっても)
  const bad = makeFixture({ marker: "match" });
  fs.writeFileSync(path.join(bad.root, "windows", "W1.id"), "not-an-agent-id\n");
  await withFixture(bad, () => {
    assert.equal(walltalkKeyOf(WID), "W1", "印の agent: 行では引ける");
    assert.equal(isRetiredWalltalk(WID), true, "印に書いた本人は止める");
    assert.equal(
      isRetiredFromFacts("ffffffff-0000-4000-8000-000000000000", "W1", {
        marker: true,
        markerAgent: WID,
        registeredId: null,
        archived: null,
      }),
      false,
      "印の相手でも登録でもない ID は止めない(アーカイブ済みと分からない)",
    );
  });
});

test("記録の archivedAt を直読みする(読めない=null、生きていれば false)", async () => {
  const fx = makeFixture({ marker: null, archived: true });
  await withFixture(fx, () => {
    assert.equal(paseoHome(), fx.home);
    assert.equal(isArchived(WID, fx.home), true);
    assert.equal(isArchived("99999999-0000-4000-8000-000000000000", fx.home), null);
    // 印が無くてもアーカイブ済みと分かれば止める
    assert.equal(isRetiredWalltalk(WID), true);
  });
});

test("印が無く、生きていると分かる壁打ちは従来どおり開く", async () => {
  await withFixture(makeFixture({ marker: null, archived: false }), async () => {
    const calls: unknown[] = [];
    let checks = 0;
    await openThreadInPane({
      serverId,
      target: WID,
      context: {},
      readAgent: async (id) => live(id),
      open: async (input) => void calls.push(input),
      checkRetired: async () => {
        checks += 1;
        return false;
      },
    });
    assert.equal(checks, 1);
    assert.deepEqual(calls, [{ agentId: WID }]);
  });
});

test("引退の印がある壁打ちは、振り替え先が無ければ記録を引かずに止まる(何も開かない)", async () => {
  await withFixture(makeFixture({ marker: "match" }), async () => {
    const calls: unknown[] = [];
    const notices: string[] = [];
    let reads = 0;
    const res = await openThreadInPane({
      serverId,
      target: WID,
      context: { placement: "right", currentPane: { kind: "thread", id: WID } },
      readAgent: async (id) => {
        reads += 1;
        return live(id);
      },
      open: async (input) => void calls.push(input),
      onNotice: (n) => notices.push(n),
      checkRetired: retiring,
    });
    assert.deepEqual(calls, [], "引退の印があるのに開いた");
    assert.equal(reads, 0, "引退の印があるのに記録を引いた");
    assert.equal(res?.reason, "walltalk-retired");
    assert.equal(res?.agentId, null);
    assert.deepEqual(notices, [RETIRED_NOTICE]);
  });
});

test("引退の印がある壁打ちは、振り替え先(この欄に答えるスレ)が生きていればそちらを開く", async () => {
  const dest = "bbbbbbbb-0000-4000-8000-000000000000";
  await withFixture(makeFixture({ marker: "match" }), async () => {
    const calls: unknown[] = [];
    const notices: string[] = [];
    const res = await openThreadInPane({
      serverId,
      target: WID,
      destination: dest,
      context: { placement: "right" },
      readAgent: async (id) => live(id),
      open: async (input) => void calls.push(input),
      onNotice: (n) => notices.push(n),
      checkRetired: retiring,
    });
    assert.deepEqual(
      calls,
      [{ agentId: dest, placement: "right" }],
      "引退した壁打ちを開いた、または振り替えなかった",
    );
    assert.equal(res?.reason, "destination");
    assert.equal(res?.agentId, dest);
    assert.deepEqual(notices, [RETIRED_NOTICE]);
  });
});

test("引退の印がある壁打ちは、振り替え先がアーカイブ済みなら開かない(出口レビュー2巡目 指摘1)", async () => {
  const dest = "cccccccc-0000-4000-8000-000000000000";
  await withFixture(makeFixture({ marker: "match" }), async () => {
    const calls: unknown[] = [];
    const res = await openThreadInPane({
      serverId,
      target: WID,
      destination: dest,
      context: { placement: "right" },
      readAgent: async (id) =>
        id === dest ? { id, archivedAt: "2026-11-22T00:00:00Z", status: "idle" } : live(id),
      open: async (input) => void calls.push(input),
      checkRetired: retiring,
    });
    assert.deepEqual(calls, [], "アーカイブ済みの振り替え先を開いた(復活させる)");
    assert.equal(res?.reason, "walltalk-retired");
    assert.equal(res?.agentId, null);
  });
});

test("印の相手と今の登録が食い違う古い印では、後継のスレは止めない(引き継ぎ後)", async () => {
  const fx = makeFixture({ marker: "stale" });
  const now = "dddddddd-0000-4000-8000-000000000000";
  fs.writeFileSync(path.join(fx.root, "windows", "W1.id"), now + "\n");
  fs.mkdirSync(path.join(fx.home, "agents", "local"), { recursive: true });
  fs.writeFileSync(
    path.join(fx.home, "agents", "local", `${now}.json`),
    JSON.stringify({ archivedAt: null }),
  );
  await withFixture(fx, async () => {
    assert.equal(isRetiredWalltalk(now), false, "印の相手が古いのに後継を止めた");
    const calls: unknown[] = [];
    await openThreadInPane({
      serverId,
      target: now,
      context: {},
      readAgent: async (id) => live(id),
      open: async (input) => void calls.push(input),
      checkRetired: async () => isRetiredWalltalk(now),
    });
    assert.deepEqual(calls, [{ agentId: now }]);
  });
});

test("後継が生きていても、印に書いた本人(引退させたスレ)は止まる(出口レビュー3巡目 指摘1)", async () => {
  const fx = makeFixture({ marker: "match" });
  const now = "dddddddd-0000-4000-8000-000000000000";
  // 印は WID、登録は後継 now へ書き換わった(引き継ぎ)。後継は生きている。
  fs.writeFileSync(path.join(fx.root, "windows", "W1.id"), now + "\n");
  fs.mkdirSync(path.join(fx.home, "agents", "local"), { recursive: true });
  fs.writeFileSync(
    path.join(fx.home, "agents", "local", `${now}.json`),
    JSON.stringify({ archivedAt: null }),
  );
  await withFixture(fx, () => {
    assert.equal(isRetiredWalltalk(WID), true, "引退させた本人が後継の生存で免除された");
    assert.equal(isRetiredWalltalk(now), false, "後継まで止めた");
  });
});

test("規則の表: Python と同じ入力に同じ答え(fail-open と印優先)", () => {
  const key = "W1";
  // 印あり・相手不明 → 止める
  assert.equal(
    isRetiredFromFacts(WID, key, {
      marker: true,
      markerAgent: null,
      registeredId: null,
      archived: null,
    }),
    true,
  );
  // 印なし・読めない → 止めない
  assert.equal(
    isRetiredFromFacts(WID, key, {
      marker: false,
      markerAgent: null,
      registeredId: null,
      archived: null,
    }),
    false,
  );
  // 印なし・アーカイブ済み → 止める
  assert.equal(
    isRetiredFromFacts(WID, key, {
      marker: false,
      markerAgent: null,
      registeredId: WID,
      archived: true,
    }),
    true,
  );
  // 後継(今の登録)・印の相手は別・生きている → 止めない
  assert.equal(
    isRetiredFromFacts(WID, key, {
      marker: true,
      markerAgent: "eeeeeeee-0000-4000-8000-000000000000",
      registeredId: WID,
      archived: false,
    }),
    false,
  );
  // 後継(今の登録)・印の相手は別・読めない → 止める(印がある限り止める)
  assert.equal(
    isRetiredFromFacts(WID, key, {
      marker: true,
      markerAgent: "eeeeeeee-0000-4000-8000-000000000000",
      registeredId: WID,
      archived: null,
    }),
    true,
  );
  // 壁打ちでない → 常に止めない
  assert.equal(
    isRetiredFromFacts(WID, null, {
      marker: true,
      markerAgent: WID,
      registeredId: WID,
      archived: true,
    }),
    false,
  );
  assert.equal(sameAgent(WID, WID.slice(0, 8)), true);
  assert.equal(sameAgent(WID, "zzzzzzzz-0000-4000-8000-000000000000"), false);
});
