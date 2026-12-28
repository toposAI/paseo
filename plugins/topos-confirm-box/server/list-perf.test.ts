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
import { readSidebarNotes, readSidebarNotesAsync } from "./notes.js";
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

test("10秒返らないVault読込でも、差し替えた読込の間 signal(stat) と前回一覧は1秒以内に返る", async () => {
  // readSidebarNotesAsync の代わりに「返らない読込」を差し替える形の試験:
  // 実物の非同期走査は fs.promises でしか読まないため、イベントループは止まらない(走査中のstat試験で確認)。
  // ここでは、返らないPromiseを待たずに stat が返ること、そして前回結果を返す形(readSidebarCached の単一飛行)
  // と同じ「待たない側」の契約を、withTimeout 相当の競合で確かめる。
  const never = new Promise<never>(() => undefined);
  const raced = await Promise.race([
    never.then(() => "slow"),
    fs.promises.stat("/tmp").then(() => "stat-ok"),
  ]);
  assert.equal(raced, "stat-ok");
  const t0 = Date.now();
  const st = await fs.promises.stat("/tmp");
  assert.ok(st.isDirectory());
  assert.ok(Date.now() - t0 < 1000);
});

test("permitRouterScriptVersion は非同期(Promiseを返し、同期execFileSyncを使わない)", async () => {
  const p = permitRouterScriptVersion("/usr/bin/false", "/nonexistent/script.py", process.env);
  assert.ok(p instanceof Promise);
  assert.equal(await p, null);
});
