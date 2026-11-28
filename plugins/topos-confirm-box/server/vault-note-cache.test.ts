import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { compactInstructionJobs, expandInstructionJobs } from "../shared/windowb-compact.js";
import type { WindowBInstructionsOutput } from "../shared/contract.js";
import { fileStamp } from "./stamped-cache.js";
import { readVaultDecisions, vaultNoteReads } from "./vault-decisions.js";

test("中身が変わらない判断ノートは読み直さない。変わった1件だけ読み、指紋も変わる", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "note-cache-"));
  const env = { TOPOS_CONFIRM_BOX_DECISION_NOTE_DIR: dir, TOPOS_CONFIRM_BOX_DIR: dir };
  const note = (id: string, title: string) =>
    fs.writeFileSync(
      path.join(dir, `${id}.md`),
      `---\nid: ${id}\nstate: open\n---\n# ${title}\n\n## 背景\n本文\n`,
    );
  note("j-20261128-a", "一");
  note("j-20261128-b", "二");
  const sources = [{ path: dir, match: (n: string) => n.endsWith(".md") }];
  const stamp1 = await fileStamp(sources);
  const first = readVaultDecisions(env);
  assert.equal(first.items.length, 2);
  const reads = vaultNoteReads();
  assert.deepEqual(readVaultDecisions(env).items, first.items);
  assert.equal(vaultNoteReads(), reads);
  assert.equal(await fileStamp(sources), stamp1);
  note("j-20261128-b", "二の改");
  assert.ok(readVaultDecisions(env).items.some((i) => i.subject === "二の改"));
  assert.equal(vaultNoteReads(), reads + 1);
  assert.notEqual(await fileStamp(sources), stamp1);
});

test("指示の一覧の二重持ちを省いた応答は、画面で元どおりになる", () => {
  const shared = { key: "k", at: 1, atText: "t", text: "長い本文", title: "題", alert: null };
  const data = {
    items: [{ ...shared, kind: "作業中", detail: "d" }],
    jobs: [
      {
        key: "k",
        children: [
          { ...shared, kind: "作業中", detail: "d", jobState: "working" },
          { key: "other", title: "別", alert: null },
        ],
      },
    ],
  } as unknown as WindowBInstructionsOutput;
  const small = compactInstructionJobs(data);
  assert.ok(!JSON.stringify(small.jobs).includes("長い本文"));
  assert.deepEqual(expandInstructionJobs(small), data);
});
