import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  isWindowAgentGone,
  noteWindowAgentError,
  noteWindowAgentOk,
  resolveWindowAgent,
  UNKNOWN_AGENT_LIMIT,
} from "./window-agent.js";

const ID = "e4f13248-e503-4aa7-ac67-a8773fcde25e";

function stateDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "window-agent-"));
  fs.mkdirSync(path.join(dir, "windows"));
  fs.writeFileSync(path.join(dir, "windows", "A.id"), `${ID}\n`);
  return dir;
}

test("A.retired があれば宛先は空", () => {
  const dir = stateDir();
  assert.equal(resolveWindowAgent({}, dir), ID);
  fs.writeFileSync(path.join(dir, "windows", "A.retired"), "key: A\n");
  assert.equal(resolveWindowAgent({}, dir), "");
});

test("Unknown agent が続いたら A.id が書き換わるまで止める", () => {
  const dir = stateDir();
  const unknown = new Error(`Unknown agent '${ID}'`);
  for (let i = 1; i < UNKNOWN_AGENT_LIMIT; i += 1) noteWindowAgentError(dir, ID, unknown);
  assert.equal(isWindowAgentGone(dir, ID), false);
  noteWindowAgentError(dir, ID, unknown);
  assert.equal(isWindowAgentGone(dir, ID), true);
  const later = new Date(Date.now() + 5_000);
  fs.utimesSync(path.join(dir, "windows", "A.id"), later, later);
  assert.equal(isWindowAgentGone(dir, ID), false);
});

test("別の失敗は数えず、成功で数え直す", () => {
  const dir = stateDir();
  for (let i = 0; i < 5; i += 1) noteWindowAgentError(dir, ID, new Error("timeout"));
  assert.equal(isWindowAgentGone(dir, ID), false);
  const unknown = new Error("Unknown agent 'x'");
  noteWindowAgentError(dir, ID, unknown);
  noteWindowAgentError(dir, ID, unknown);
  noteWindowAgentOk(dir);
  noteWindowAgentError(dir, ID, unknown);
  assert.equal(isWindowAgentGone(dir, ID), false);
});
