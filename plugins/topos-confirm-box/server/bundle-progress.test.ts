/** 束の経過(詳細の `bundle` 欄): 道具の成功・失敗・時間切れ・束なし。 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { PriorityDetailSchema } from "../shared/contract.js";
import {
  readBundleField,
  resolveBundleRunner,
  toBundleProgress,
  type BundleProgress,
} from "./bundle-progress.js";

const GOOD = {
  bundle_id: "A01",
  bundle_name: "保存画面",
  path: "/Users/x/Obsidian_Vault/Paseo/束/A01__保存画面.md",
  entries: ["<!-- bundle-entry ui-0000000001@- -->\n..."],
  items: [
    {
      ledgerId: "ui-0000000001",
      at: "2026-12-21 10:00",
      title: "保存を直す",
      tests: "ok",
      report: "/r/報告.md",
      lines: ["<!-- bundle-entry ui-0000000001@- -->", "- 台帳ID: ui-0000000001"],
    },
  ],
};

const DETAIL = {
  note: "",
  thread: null,
  related: [],
  pendingQuestions: [],
};

test("道具の成功は契約の形になる", () => {
  assert.deepEqual(toBundleProgress(GOOD), {
    id: "A01",
    name: "保存画面",
    path: GOOD.path,
    entries: [
      {
        ledgerId: "ui-0000000001",
        at: "2026-12-21 10:00",
        title: "保存を直す",
        tests: "ok",
        report: "/r/報告.md",
        lines: GOOD.items[0].lines,
      },
    ],
  });
});

test("束なし(error)・壊れた JSON は null", () => {
  assert.equal(toBundleProgress({ error: "束に結びつかない", project: "p1" }), null);
  assert.equal(toBundleProgress({ bundle_id: "" }), null);
  assert.equal(toBundleProgress(null), null);
  const runner = resolveBundleRunner({ TOPOS_CONFIRM_BOX_BUNDLE_CLI_DIR: "/nonexistent" });
  assert.equal(runner, null);
});

test("失敗(例外)は欄を出さない", async () => {
  assert.equal(
    await readBundleField(async () => {
      throw new Error("壊れた");
    }, "p1"),
    undefined,
  );
});

test("時間切れは欄を出さない", async () => {
  const slow = (): Promise<BundleProgress | null> => new Promise(() => {});
  assert.equal(await readBundleField(slow, "p1", 20), undefined);
});

test("取れたときは欄に入り、契約を通る", async () => {
  const got = await readBundleField(async () => toBundleProgress(GOOD), "p1");
  assert.equal(got?.id, "A01");
  assert.ok(PriorityDetailSchema.parse({ ...DETAIL, bundle: got }));
});

test("契約の bundle は任意の欄(無くても通る)", () => {
  assert.ok(PriorityDetailSchema.parse(DETAIL));
});
