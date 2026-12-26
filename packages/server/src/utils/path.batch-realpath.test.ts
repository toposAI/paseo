import { mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";

import { createBatchRealpathRelativizer, getRealpathAwareRelativePath } from "./path.js";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "batch-realpath-"));
  mkdirSync(join(dir, "a"));
  mkdirSync(join(dir, "b"));
  symlinkSync(join(dir, "a"), join(dir, "link"));
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("resolves each path once per batch", () => {
  const seen: string[] = [];
  const relativize = createBatchRealpathRelativizer((value) => {
    seen.push(value);
    return [];
  });
  relativize("/r", "/r/x");
  relativize("/r", "/r/x");
  relativize("/r", "/r/y");
  expect(seen).toEqual(["/r", "/r/x", "/r/y"]);
});

test("matches the uncached result, and a new batch sees a repointed symlink", () => {
  const link = join(dir, "link");
  const inA = join(dir, "a");
  expect(createBatchRealpathRelativizer()(link, inA)).toBe(getRealpathAwareRelativePath(link, inA));
  expect(createBatchRealpathRelativizer()(link, inA)).toBe("");
  unlinkSync(link);
  symlinkSync(join(dir, "b"), link);
  expect(createBatchRealpathRelativizer()(link, inA)).toBeNull();
});
