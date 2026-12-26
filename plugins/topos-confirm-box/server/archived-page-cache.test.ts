import assert from "node:assert/strict";
import { test } from "node:test";

import { createArchivedPageCache } from "./archived-page-cache.js";

const agents = (...ids: string[]) => ids.map((id) => ({ id }));
const ids = (list: { id?: unknown }[]) => list.map((a) => a.id);

function setup() {
  let time = 0;
  let calls = 0;
  let page = agents("a", "old");
  const read = createArchivedPageCache(1000, () => time);
  const fetch = async () => {
    calls += 1;
    return page;
  };
  return {
    read: (live: string[], rows: string[] = []) => read(agents(...live), rows, fetch),
    calls: () => calls,
    tick: (ms: number) => (time += ms),
    setPage: (...next: string[]) => (page = agents(...next)),
  };
}

test("変化が無ければ引き直さず、生きているスレは返さない", async () => {
  const s = setup();
  assert.deepEqual(ids(await s.read(["a"])), ["old"]);
  assert.deepEqual(ids(await s.read(["a", "new"])), ["old"]);
  assert.equal(s.calls(), 1);
});

test("生きていたスレが消えたら、すぐ引き直して畳み済みに出す", async () => {
  const s = setup();
  await s.read(["a", "b"]);
  s.setPage("b", "old");
  assert.deepEqual(ids(await s.read(["a"])), ["b", "old"]);
  assert.equal(s.calls(), 2);
});

test("未知の行が増えた時と、期限切れで引き直す", async () => {
  const s = setup();
  await s.read(["a"], ["r1"]);
  await s.read(["a"], ["r1", "r2"]);
  assert.equal(s.calls(), 2);
  s.tick(1000);
  await s.read(["a"], ["r1", "r2"]);
  assert.equal(s.calls(), 3);
});

test("同時の呼び出しは1回にまとめ、失敗は控えに残さない", async () => {
  const read = createArchivedPageCache();
  let calls = 0;
  const bad = async () => {
    calls += 1;
    throw new Error("x");
  };
  await Promise.all([assert.rejects(read([], [], bad)), assert.rejects(read([], [], bad))]);
  assert.equal(calls, 1);
  assert.deepEqual(await read([], [], async () => agents("z")), agents("z"));
});
