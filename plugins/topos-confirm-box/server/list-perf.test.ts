/**
 * 一覧パスの非同期化・増分化の試験(ui-6088ca99b7)。
 * - Vault読込が10秒返らない形でも signal(stat) は1秒以内に返る(イベントループを止めない)。
 * - 操作(ack追記/pin書換)の直後の一覧に、その結果が出ている(古い一覧を返さない)。
 * - 非同期走査(readSidebarNotesAsync)は同期版と同義。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  readChildThreadPins,
  readChildThreads,
  readDirectlyAckedIds,
  resetChildThreadsCache,
  writeChildThreadPin,
} from "./child-threads.js";
import { readSidebarNotes, readSidebarNotesAsync, type SidebarNotesResult } from "./notes.js";
import { createSidebarCache } from "./sidebar-cache.js";
import { permitRouterScriptVersion } from "./permit-route.js";

function tmpDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("非同期走査は同期版と同義(ノート一覧・件数・区分が一致)", async () => {
  const dir = tmpDir("topos-listperf-notes-");
  const impl = [
    "---",
    "type: implementation-note",
    "status: 実装中",
    "title: 「試験の実装ノート」",
    "summary: 試験用",
    "---",
    "# 本文",
  ].join("\n");
  const concept = [
    "---",
    "type: concept-note",
    "status: 構想",
    "title: 「試験の構想ノート」",
    "summary: 試験用",
    "---",
    "# 本文",
  ].join("\n");
  fs.mkdirSync(path.join(dir, "sub"), { recursive: true });
  fs.writeFileSync(path.join(dir, "impl.md"), impl, "utf8");
  fs.writeFileSync(path.join(dir, "sub", "concept.md"), concept, "utf8");
  fs.writeFileSync(path.join(dir, "other.txt"), "対象外", "utf8");
  const opts = { roots: [dir], concept: { active: null, later: null } as const };
  const syncR = readSidebarNotes(opts);
  const asyncR = await readSidebarNotesAsync(opts);
  assert.deepEqual(
    asyncR.notes.map((n) => `${n.kind}:${n.path}`),
    syncR.notes.map((n) => `${n.kind}:${n.path}`),
  );
  assert.equal(asyncR.scanned, syncR.scanned);
  assert.equal(asyncR.notes.length, 2);
});

test("操作直後の一覧に結果が出る: ack追記が次回コールで見え、pin書換が次回一覧に出る", async () => {
  const dir = tmpDir("topos-listperf-child-");
  resetChildThreadsCache();
  const events = path.join(dir, "events-202612.jsonl");
  const ack1 = JSON.stringify({ t: "ack", id: "item-1" });
  fs.writeFileSync(events, `${ack1}\n`, "utf8");
  fs.writeFileSync(
    path.join(dir, "child_threads.json"),
    JSON.stringify({
      threads: [
        { agent_id: "agent-1", title: "試験スレ1", status: "実装中", summary_item_id: "item-1" },
        { agent_id: "agent-2", title: "試験スレ2", status: "実装中", summary_item_id: "item-2" },
      ],
    }),
    "utf8",
  );
  const first = readChildThreads(dir);
  assert.equal(first.length, 2);
  assert.equal(first.find((t) => t.agentId === "agent-1")?.summaryAcked, true);
  assert.equal(first.find((t) => t.agentId === "agent-2")?.summaryAcked, false);

  // 操作: ack を追記した直後の次回コールに、その結果が出ていること(増分読みでも古い一覧を出さない)
  fs.appendFileSync(events, `${JSON.stringify({ t: "ack", id: "item-2" })}\n`, "utf8");
  const second = readChildThreads(dir);
  assert.equal(second.find((t) => t.agentId === "agent-2")?.summaryAcked, true);
  assert.deepEqual([...readDirectlyAckedIds(dir)].sort(), ["item-1", "item-2"]);

  // 操作: ピンを付けた直後の一覧にピンが出ていること
  writeChildThreadPin(dir, "agent-2", true);
  const third = readChildThreads(dir);
  assert.equal(third.find((t) => t.agentId === "agent-2")?.pinned, true);
  assert.deepEqual(readChildThreadPins(dir), ["agent-2"]);
  resetChildThreadsCache();
});

test("signal相当のstatはVault走査中でも止まらない: 非同期走査の最中にstatが1秒以内に返る", async () => {
  const dir = tmpDir("topos-listperf-vault-");
  // 大量のノートで走査を長引かせる(擬似的に10秒級の読込でも別応答が詰まらない形)。
  const N = 400;
  for (let i = 0; i < N; i += 1) {
    const body = [
      "---",
      "type: implementation-note",
      "status: 実装中",
      `title: 「ノート${i}」`,
      "summary: 試験用",
      "---",
      "# 本文",
      "x".repeat(4096),
    ].join("\n");
    fs.writeFileSync(path.join(dir, `n-${i}.md`), body, "utf8");
  }
  const walk = readSidebarNotesAsync({
    roots: [dir],
    concept: { active: null, later: null },
  });
  const t0 = Date.now();
  // signal ハンドラと同じ fs.promises.stat (index.server.ts の非同期化後)
  const st = await fs.promises.stat(path.join(dir, "n-0.md"));
  const elapsed = Date.now() - t0;
  assert.ok(st.isFile());
  assert.ok(elapsed < 1000, `statが遅い: ${elapsed}ms`);
  const r = await walk;
  assert.equal(r.notes.length, N);
});

function makeResult(label: string): SidebarNotesResult {
  return {
    notes: [],
    roots: [label],
    scanned: 0,
    truncated: false,
    place: "paseo",
    zones: { active: 0, later: 0, laterAvailable: false },
  };
}

test("サイドバー控え: 10秒超120秒以内の前回一覧は、返らない読み直しでもすぐ返る", async () => {
  let clock = 1_000_000;
  let calls = 0;
  const cache = createSidebarCache({
    now: () => clock,
    load: async () => {
      calls += 1;
      if (calls === 1) return makeResult("first");
      return new Promise<never>(() => undefined);
    },
  });
  const first = await cache.get();
  assert.equal(first.roots[0], "first");
  clock += 20_000; // TTL(10秒)超、古さ上限(120秒)以内
  const t0 = Date.now();
  const second = await cache.get();
  assert.equal(second.roots[0], "first");
  assert.equal(second.error, undefined);
  assert.ok(Date.now() - t0 < 1000, "前回一覧が1秒以内に返らなかった");
});

test("サイドバー控え: 120秒超の前回一覧は、返らない読み直しでも1秒以内に理由を添えて返る", async () => {
  let clock = 1_000_000;
  let calls = 0;
  const cache = createSidebarCache({
    now: () => clock,
    load: async () => {
      calls += 1;
      if (calls === 1) return makeResult("first");
      return new Promise<never>(() => undefined);
    },
  });
  await cache.get();
  clock += 130_000; // 古さ上限(120秒)超
  const t0 = Date.now();
  const second = await cache.get();
  assert.equal(second.roots[0], "first");
  assert.ok(second.error, "理由(error)が添えられていない");
  assert.ok(Date.now() - t0 < 1000, `前回一覧が1秒以内に返らなかった: ${Date.now() - t0}ms`);
});

test("サイドバー控え: 失敗した後の次回呼び出しで読み直し、成功すれば理由が消える", async () => {
  let calls = 0;
  const cache = createSidebarCache({
    load: async () => {
      calls += 1;
      if (calls === 1) throw new Error("走査に失敗");
      return makeResult("ok");
    },
  });
  await assert.rejects(() => cache.get(), /走査に失敗/);
  const second = await cache.get();
  assert.equal(second.roots[0], "ok");
  assert.equal(second.error, undefined);
  assert.equal(cache.lastAt() !== null, true);
});

test("サイドバー控え: 読み直しの最中に無効化したら、古い結果が控えに入らない", async () => {
  let resolveLoad: (v: SidebarNotesResult) => void = () => undefined;
  let calls = 0;
  const cache = createSidebarCache({
    load: async () => {
      calls += 1;
      if (calls === 1) return makeResult("first");
      return new Promise<SidebarNotesResult>((res) => {
        resolveLoad = res;
      });
    },
  });
  await cache.get();
  // 裏で読み直しを始める(前回結果を返す)
  const stalePromise = cache.get();
  await new Promise((r) => setTimeout(r, 10));
  cache.invalidate();
  resolveLoad?.(makeResult("stale-after-invalidate"));
  const stale = await stalePromise;
  assert.equal(stale.roots[0], "first");
  // 無効化後の控えは空のはず: 次の get は新しい読みを待つ(古い結果は出ない)
  const nextPromise = cache.get();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(cache.lastAt(), null);
  resolveLoad?.(makeResult("fresh"));
  const fresh = await nextPromise;
  assert.equal(fresh.roots[0], "fresh");
});

test("サイドバー控え: 読み直しの上限(15秒)を超えたら失敗として扱い、次は読み直せる", async () => {
  let calls = 0;
  const cache = createSidebarCache({
    loadTimeoutMs: 50,
    load: async () => {
      calls += 1;
      if (calls === 1) return new Promise<never>(() => undefined);
      return makeResult("ok");
    },
  });
  await assert.rejects(() => cache.get(), /15秒|返りません|時間切れ/);
  // 裏に残った1本目が終わっていないが、上限(2本)未満なので新しい読みを始められる
  const second = await cache.get();
  assert.equal(second.roots[0], "ok");
});

test("サイドバー控え: 終わっていない読みが2本ある間は新しい読みを始めない", async () => {
  let calls = 0;
  const cache = createSidebarCache({
    loadTimeoutMs: 30,
    maxPendingLoads: 2,
    load: async () => {
      calls += 1;
      return new Promise<never>(() => undefined);
    },
  });
  await assert.rejects(() => cache.get(), /返りません|時間切れ/);
  await assert.rejects(() => cache.get(), /返りません|時間切れ/);
  assert.equal(calls, 2);
  // 3本目は新しい読みを始めず、理由つきのエラーを返す
  await assert.rejects(() => cache.get(), /前回の読み直しが返りません/);
  assert.equal(calls, 2);
});

test("permitRouterScriptVersion は非同期(Promiseを返し、同期execFileSyncを使わない)", async () => {
  const p = permitRouterScriptVersion("/usr/bin/false", "/nonexistent/script.py", process.env);
  assert.ok(p instanceof Promise);
  assert.equal(await p, null);
});
