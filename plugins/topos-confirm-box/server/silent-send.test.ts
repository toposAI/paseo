import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { silentSendFromPane } from "./card-direct.js";

function fakeCli(exit: number): { dir: string; env: NodeJS.ProcessEnv } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "silent-"));
  fs.mkdirSync(path.join(dir, "scripts"));
  const out = path.join(dir, "got.txt");
  fs.writeFileSync(
    path.join(dir, "scripts", "confirm_box_chat_silent_send.py"),
    `import sys\nopen(${JSON.stringify(out)},"w").write(" ".join(sys.argv[1:])+"|"+sys.stdin.read())\nsys.exit(${exit})\n`,
  );
  return {
    dir,
    env: { TOPOS_CONFIRM_BOX_JUDGMENT_CLI_DIR: dir, TOPOS_CONFIRM_BOX_JUDGMENT_PYTHON: "python3" },
  };
}

test("silentSendFromPane passes dest and text, true on exit 0", async () => {
  const { dir, env } = fakeCli(0);
  assert.equal(await silentSendFromPane({ dest: "abc", text: "こんにちは" }, env), true);
  assert.equal(fs.readFileSync(path.join(dir, "got.txt"), "utf8"), "--dest abc|こんにちは");
});

test("silentSendFromPane false on failure, empty text, or missing script", async () => {
  const bad = fakeCli(1);
  assert.equal(await silentSendFromPane({ dest: "abc", text: "x" }, bad.env), false);
  assert.equal(await silentSendFromPane({ dest: "abc", text: " " }, bad.env), false);
  const none = { TOPOS_CONFIRM_BOX_JUDGMENT_CLI_DIR: "/nonexistent" };
  assert.equal(await silentSendFromPane({ dest: "abc", text: "x" }, none), false);
});
