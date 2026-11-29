import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { readArchivedChildThreadIds } from "./child-threads.js";
import { readRegistryEntries } from "./vault-decisions.js";

function put(dir: string, name: string, threads: unknown[]): void {
  fs.writeFileSync(path.join(dir, name), JSON.stringify({ threads }));
}

test("アーカイブの行も引け、同じ id は本体が勝つ", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "reg-archive-"));
  put(dir, "child_threads.json", [{ agent_id: "b", title: "本体", archived: false }]);
  put(dir, "child_threads.archive-202610.json", [
    { agent_id: "a", title: "古い", archived: true },
    { agent_id: "b", title: "古い版", archived: true },
  ]);
  assert.deepEqual([...readArchivedChildThreadIds(dir)], ["a"]);
  const entries = readRegistryEntries(dir);
  assert.deepEqual(
    entries.map((e) => [e.agentId, e.title]),
    [
      ["a", "古い"],
      ["b", "本体"],
    ],
  );
});
