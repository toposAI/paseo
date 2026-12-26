import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

import {
  areEquivalentPaths,
  createPathContainmentMatcher,
  createPathEquivalenceMatcher,
  createRealpathContainmentMatcher,
  getRealpathAwareRelativePath,
  isPathInsideRoot,
  isRealpathInsideRoot,
} from "./path.js";

describe("path equivalence", () => {
  test.each([
    ["C:/Users/Administrator/GhostFactory", "C:\\Users\\Administrator\\GhostFactory"],
    ["d:\\Projects\\paseo", "D:\\Projects\\paseo"],
    ["C:\\Users\\Administrator\\GhostFactory\\", "C:\\Users\\Administrator\\GhostFactory"],
    [String.raw`\\?\C:\Users\Administrator\GhostFactory`, "C:\\Users\\Administrator\\GhostFactory"],
    [String.raw`\\?\UNC\server\share\GhostFactory`, String.raw`\\server\share\GhostFactory`],
  ])("matches Windows-equivalent cwd forms", (left, right) => {
    expect(areEquivalentPaths(left, right)).toBe(true);
    expect(createPathEquivalenceMatcher(left)(right)).toBe(true);
  });

  test("keeps POSIX path casing significant", () => {
    expect(
      areEquivalentPaths("/Users/Administrator/GhostFactory", "/users/administrator/ghostfactory"),
    ).toBe(false);
  });

  test("checks POSIX root containment without prefix false positives", () => {
    expect(isPathInsideRoot("/opt/paseo", "/opt/paseo/node_modules/@getpaseo/server")).toBe(true);
    expect(isPathInsideRoot("/opt/paseo", "/opt/paseo-other")).toBe(false);
  });

  test("checks Windows root containment case-insensitively", () => {
    expect(
      isPathInsideRoot("C:\\Paseo\\node_modules", "c:/paseo/node_modules/@getpaseo/server"),
    ).toBe(true);
    expect(isPathInsideRoot("C:\\Paseo\\node_modules", "C:\\Paseo\\node_modules-other")).toBe(
      false,
    );
  });

  test("preserves the casing of Windows relative suffixes", () => {
    expect(getRealpathAwareRelativePath("C:\\Repo\\.git", "c:\\repo\\.git\\HEAD")).toBe("HEAD");
    expect(
      getRealpathAwareRelativePath("C:\\Repo\\.git", "c:\\repo\\.git\\refs\\heads\\FeatureCase"),
    ).toBe("refs\\heads\\FeatureCase");
  });

  test.skipIf(process.platform === "win32")(
    "derives the contained suffix from a realpath-equivalent root",
    () => {
      const tempDir = mkdtempSync(join(tmpdir(), "paseo-path-"));
      try {
        const realRoot = join(tempDir, "real-root");
        const nestedPath = join(realRoot, "packages", "app");
        const aliasRoot = join(tempDir, "root-alias");
        mkdirSync(nestedPath, { recursive: true });
        symlinkSync(realRoot, aliasRoot, "dir");

        expect(getRealpathAwareRelativePath(aliasRoot, nestedPath)).toBe(join("packages", "app"));
        expect(getRealpathAwareRelativePath(aliasRoot, tempDir)).toBeNull();
      } finally {
        rmSync(tempDir, { recursive: true, force: true });
      }
    },
  );
});

describe("indexed path containment", () => {
  test("preserves POSIX case and component boundaries for ancestor and exact checks", () => {
    const matcher = createPathContainmentMatcher({
      roots: ["/repo/Build/", "/repo/cache"],
      compareAsWindows: false,
    });
    expect(matcher.matches("/repo/Build/nested/file")).toBe(true);
    expect(matcher.matches("/repo/cache")).toBe(true);
    expect(matcher.matches("/repo/Build-sibling/file")).toBe(false);
    expect(matcher.matches("/repo/build/file")).toBe(false);
    expect(matcher.matches("/repo")).toBe(false);

    expect(matcher.matchesExact("/repo/Build")).toBe(true);
    expect(matcher.matchesExact("/repo/Build/")).toBe(true);
    expect(matcher.matchesExact("/repo/cache")).toBe(true);
    expect(matcher.matchesExact("/repo/Build/nested/file")).toBe(false);
    expect(matcher.matchesExact("/repo/build")).toBe(false);
  });

  test("normalizes Windows case, separators and extended namespaces", () => {
    const matcher = createPathContainmentMatcher({
      roots: ["C:/Repo/Build", String.raw`\\server\share\cache`],
      compareAsWindows: true,
    });
    expect(matcher.matches(String.raw`\\?\C:\REPO\build\file`)).toBe(true);
    expect(matcher.matches(String.raw`\\?\UNC\SERVER\SHARE\Cache\file`)).toBe(true);
    expect(matcher.matches("C:/Repo/Build-Sibling/file")).toBe(false);
    expect(matcher.matches(String.raw`\\server\share\cache-sibling\file`)).toBe(false);

    expect(matcher.matchesExact(String.raw`\\?\C:\REPO\build`)).toBe(true);
    expect(matcher.matchesExact(String.raw`\\?\UNC\SERVER\SHARE\Cache`)).toBe(true);
    expect(matcher.matchesExact(String.raw`\\?\C:\REPO\build\file`)).toBe(false);
  });

  test("handles filesystem roots and empty sets", () => {
    const posixRoot = createPathContainmentMatcher({ roots: ["/"], compareAsWindows: false });
    expect(posixRoot.matches("/repo/file")).toBe(true);
    expect(posixRoot.matchesExact("/")).toBe(true);
    expect(posixRoot.matchesExact("/repo")).toBe(false);

    const winRoot = createPathContainmentMatcher({ roots: ["C:/"], compareAsWindows: true });
    expect(winRoot.matches("c:/repo/file")).toBe(true);
    expect(winRoot.matchesExact("c:\\")).toBe(true);

    const empty = createPathContainmentMatcher({ roots: [], compareAsWindows: false });
    expect(empty.matches("/repo/file")).toBe(false);
    expect(empty.matchesExact("/repo/file")).toBe(false);
  });
});

describe("createRealpathContainmentMatcher", () => {
  function withTree(run: (base: string) => void): void {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "paseo-containment-")));
    try {
      mkdirSync(join(base, "repo", "ignored"), { recursive: true });
      symlinkSync(join(base, "repo"), join(base, "link"), "dir");
      run(base);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }

  test.skipIf(process.platform === "win32")("answers like isRealpathInsideRoot", () => {
    withTree((base) => {
      writeFileSync(join(base, "repo", "ignored", "a"), "");
      writeFileSync(join(base, "repo", "kept"), "");
      symlinkSync(join(base, "repo", "ignored"), join(base, "repo", "alias"), "dir");
      for (const root of [join(base, "repo", "ignored"), join(base, "link", "ignored")]) {
        const matches = createRealpathContainmentMatcher({
          roots: [root],
          compareAsWindows: false,
        });
        for (const candidate of [
          join(base, "repo", "ignored"),
          join(base, "repo", "ignored", "a"),
          join(base, "link", "ignored", "a"),
          join(base, "repo", "alias", "a"),
          join(base, "repo", "ignored", "deleted"),
          join(base, "link", "ignored", "deleted"),
          join(base, "repo", "kept"),
          join(base, "repo", "ignored-sibling"),
        ]) {
          expect([root, candidate, matches(candidate)]).toEqual([
            root,
            candidate,
            isRealpathInsideRoot(root, candidate),
          ]);
        }
      }
    });
  });

  test("resolves each root once and a candidate at most once", () => {
    const roots = Array.from({ length: 558 }, (_, index) => `/repo/ignored-${index}`);
    let resolutions = 0;
    const matches = createRealpathContainmentMatcher({
      roots,
      exact: ["/repo"],
      compareAsWindows: false,
      resolve: () => {
        resolutions += 1;
        return [];
      },
    });
    expect(resolutions).toBe(559);
    for (let index = 0; index < 200; index += 1) {
      expect(matches(`/repo/src/file-${index}`)).toBe(false);
    }
    expect(resolutions).toBe(759);
    expect(matches("/repo/ignored-557/output.js")).toBe(true);
    expect(matches("/repo")).toBe(true);
    expect(resolutions).toBe(759);
  });
});
