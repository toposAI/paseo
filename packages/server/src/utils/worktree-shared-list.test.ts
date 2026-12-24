import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { isPaseoOwnedWorktreeCwd } from "./worktree.js";

const roots: string[] = [];

afterEach(() => {
  delete process.env.GIT_TRACE;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test("lists a repository's worktrees once, and again after one is added", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "wt-shared-")));
  roots.push(root);
  const repo = join(root, "repo");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "pipe" });
  mkdirSync(repo);
  git("init", "-b", "main");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "--allow-empty", "-m", "i");
  const addWorktree = (name: string) => {
    git("worktree", "add", "-b", name, join(root, name));
    const adminDir = join(repo, ".git", "worktrees", name, "paseo");
    mkdirSync(adminDir);
    writeFileSync(
      join(adminDir, "worktree.json"),
      JSON.stringify({ version: 1, baseRefName: "main" }),
    );
    return join(root, name);
  };
  const first = addWorktree("one");
  const second = addWorktree("two");
  const trace = join(root, "trace.log");
  writeFileSync(trace, "");
  process.env.GIT_TRACE = trace;
  const listCount = () =>
    readFileSync(trace, "utf8").match(/built-in: git worktree list/g)?.length ?? 0;
  const owned = async (cwd: string) =>
    (await isPaseoOwnedWorktreeCwd(cwd, { paseoHome: join(root, "home") })).allowed;

  expect(await owned(first)).toBe(true);
  expect(await owned(second)).toBe(true);
  expect(listCount()).toBe(1);

  delete process.env.GIT_TRACE;
  const third = addWorktree("three");
  process.env.GIT_TRACE = trace;
  expect(await owned(third)).toBe(true);
  expect(listCount()).toBe(2);
});
