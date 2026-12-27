import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { setTimeout as delay } from "node:timers/promises";
import os from "node:os";
import path, { join } from "node:path";
import type pino from "pino";
import type { ForgeService } from "../services/forge-service.js";
import type {
  CheckoutSnapshotFacts,
  CheckoutStatusGit,
  PullRequestStatusResult,
} from "../utils/checkout-git.js";
import {
  WORKSPACE_GIT_OBSERVATION_SETUP_CONCURRENCY,
  WORKSPACE_GIT_REFRESH_CONCURRENCY,
  WORKSPACE_GIT_WATCHER_SUBSCRIBE_TIMEOUT_MS,
  WorkspaceGitServiceImpl,
  type WorkspaceGitRuntimeSnapshot,
} from "./workspace-git-service.js";

const REPO_CWD = path.resolve("/tmp/repo");

function createLogger() {
  const logger = {
    child: () => logger,
    debug: vi.fn(),
    warn: vi.fn(),
  };
  return logger;
}

function createSnapshot(
  cwd: string,
  overrides?: {
    git?: Partial<WorkspaceGitRuntimeSnapshot["git"]>;
    forge?: Partial<WorkspaceGitRuntimeSnapshot["forge"]>;
  },
): WorkspaceGitRuntimeSnapshot {
  const base: WorkspaceGitRuntimeSnapshot = {
    cwd,
    git: {
      isGit: true,
      repoRoot: cwd,
      mainRepoRoot: null,
      currentBranch: "main",
      remoteUrl: "https://github.com/acme/repo.git",
      isPaseoOwnedWorktree: false,
      isDirty: false,
      baseRef: "main",
      aheadBehind: { ahead: 0, behind: 0 },
      aheadOfOrigin: 0,
      behindOfOrigin: 0,
      hasRemote: true,
      diffStat: { additions: 1, deletions: 0 },
    },
    forge: {
      featuresEnabled: true,
      pullRequest: {
        url: "https://github.com/acme/repo/pull/123",
        title: "Update feature",
        state: "open",
        baseRefName: "main",
        headRefName: "feature",
        isMerged: false,
      },
      error: null,
    },
  };

  const featuresEnabled = overrides?.forge?.featuresEnabled ?? base.forge.featuresEnabled;
  const authState =
    overrides?.forge?.authState ?? (featuresEnabled ? "authenticated" : "no_remote");
  const forgeName = resolveSnapshotForgeName(featuresEnabled, overrides);
  return {
    cwd,
    git: {
      ...base.git,
      ...overrides?.git,
    },
    forge: {
      ...base.forge,
      ...overrides?.forge,
      featuresEnabled,
      authState,
      ...(forgeName ? { forge: forgeName } : {}),
      pullRequest: resolveSnapshotPullRequest(base, overrides),
      error: resolveSnapshotError(base, overrides),
    },
  };
}

function hasForgeOverride(
  overrides: { forge?: Partial<WorkspaceGitRuntimeSnapshot["forge"]> } | undefined,
  key: keyof WorkspaceGitRuntimeSnapshot["forge"],
): boolean {
  return Boolean(overrides?.forge && key in overrides.forge);
}

function resolveSnapshotForgeName(
  featuresEnabled: boolean,
  overrides: { forge?: Partial<WorkspaceGitRuntimeSnapshot["forge"]> } | undefined,
): string | undefined {
  if (hasForgeOverride(overrides, "forge")) {
    return overrides?.forge?.forge;
  }
  return featuresEnabled ? "github" : undefined;
}

function resolveSnapshotPullRequest(
  base: WorkspaceGitRuntimeSnapshot,
  overrides: { forge?: Partial<WorkspaceGitRuntimeSnapshot["forge"]> } | undefined,
): WorkspaceGitRuntimeSnapshot["forge"]["pullRequest"] {
  if (hasForgeOverride(overrides, "pullRequest")) {
    return overrides?.forge?.pullRequest ?? null;
  }
  return base.forge.pullRequest;
}

function resolveSnapshotError(
  base: WorkspaceGitRuntimeSnapshot,
  overrides: { forge?: Partial<WorkspaceGitRuntimeSnapshot["forge"]> } | undefined,
): WorkspaceGitRuntimeSnapshot["forge"]["error"] {
  if (hasForgeOverride(overrides, "error")) {
    return overrides?.forge?.error ?? null;
  }
  return base.forge.error;
}

function createCheckoutStatus(
  cwd: string,
  overrides?: Partial<CheckoutStatusGit>,
): CheckoutStatusGit {
  return {
    isGit: true,
    repoRoot: cwd,
    mainRepoRoot: null,
    currentBranch: "main",
    isDirty: false,
    baseRef: "main",
    aheadBehind: { ahead: 0, behind: 0 },
    aheadOfOrigin: 0,
    behindOfOrigin: 0,
    hasRemote: true,
    remoteUrl: "https://github.com/acme/repo.git",
    isPaseoOwnedWorktree: false,
    ...overrides,
  };
}

function createCheckoutSnapshotFacts(cwd: string): CheckoutSnapshotFacts {
  return {
    isGit: true,
    worktreeRoot: cwd,
    currentBranch: "main",
    remoteUrl: "https://github.com/acme/repo.git",
    absoluteGitDir: join(cwd, ".git"),
    gitCommonDir: join(cwd, ".git"),
    paseoWorktree: { isPaseoOwnedWorktree: false },
    storedBaseRef: null,
    resolvedBaseRef: "main",
    mainRepoRoot: null,
    comparisonBaseRef: null,
    branchRemoteName: "origin",
    branchMergeRef: "refs/heads/main",
    pullRequestLookupTarget: { headRef: "main" },
  };
}

function createPullRequestStatusResult(
  overrides?: Partial<PullRequestStatusResult>,
): PullRequestStatusResult {
  return {
    status: {
      url: "https://github.com/acme/repo/pull/123",
      title: "Update feature",
      state: "open",
      baseRefName: "main",
      headRefName: "feature",
      isMerged: false,
    },
    authState: "authenticated",
    featuresEnabled: true,
    githubFeaturesEnabled: true,
    ...overrides,
  };
}

async function flushPromises(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve();
  }
}

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createAsyncSubscription() {
  return {
    updateIgnore: vi.fn(() => Promise.resolve()),
    unsubscribe: vi.fn(() => Promise.resolve()),
  };
}

function createGitHubServiceStub(): ForgeService {
  return {
    listPullRequests: vi.fn(async () => []),
    listIssues: vi.fn(async () => []),
    searchIssuesAndPrs: vi.fn(async () => ({
      items: [],
      featuresEnabled: true,
      githubFeaturesEnabled: true,
    })),
    getPullRequest: vi.fn(async () => ({
      number: 1,
      title: "PR",
      url: "https://github.com/acme/repo/pull/1",
      state: "OPEN",
      body: null,
      baseRefName: "main",
      headRefName: "feature",
      labels: [],
    })),
    getPullRequestHeadRef: vi.fn(async () => "feature"),
    getPullRequestCheckoutTarget: vi.fn(async ({ number }) => ({
      number,
      baseRefName: "main",
      headRefName: "feature",
      headOwnerLogin: null,
      headRepositorySshUrl: null,
      headRepositoryUrl: null,
      isCrossRepository: false,
    })),
    getCurrentPullRequestStatus: vi.fn(async () => null),
    createPullRequest: vi.fn(async () => ({
      url: "https://github.com/acme/repo/pull/1",
      number: 1,
    })),
    mergePullRequest: vi.fn(async () => ({ success: true })),
    isAuthenticated: vi.fn(async () => true),
    authProbeCanThrow: true,
    invalidate: vi.fn(),
  };
}

interface CreateServiceTestOptions {
  subscribe?: ReturnType<typeof vi.fn>;
  getCheckoutStatus?: ReturnType<typeof vi.fn>;
  getCheckoutSnapshotFacts?: ReturnType<typeof vi.fn>;
  getCheckoutShortstat?: ReturnType<typeof vi.fn>;
  getCheckoutWorktreeState?: ReturnType<typeof vi.fn>;
  getPullRequestStatus?: ReturnType<typeof vi.fn>;
  github?: ForgeService;
  resolveAbsoluteGitDir?: ReturnType<typeof vi.fn>;
  hasOriginRemote?: ReturnType<typeof vi.fn>;
  runGitFetch?: ReturnType<typeof vi.fn>;
  runGitCommand?: ReturnType<typeof vi.fn>;
  getWorkspaceGitSelfHealPhaseMs?: (cwd: string) => number;
  now?: () => Date;
}

function buildDefaultTestServiceDeps() {
  return {
    subscribe: vi.fn(async () => ({
      updateIgnore: vi.fn(async () => {}),
      unsubscribe: vi.fn(async () => {}),
    })),
    getCheckoutSnapshotFacts: vi.fn(async (cwd: string) => createCheckoutSnapshotFacts(cwd)),
    getCheckoutRefDerivedState: vi.fn(async (_cwd, facts, current) => ({
      ...current,
      upstreamStatus: facts.upstreamStatus,
    })),
    getCheckoutStatus: vi.fn(async (cwd: string) => createCheckoutStatus(cwd)),
    getCheckoutShortstat: vi.fn(async () => ({
      additions: 1,
      deletions: 0,
    })),
    getCheckoutWorktreeState: vi.fn(),
    getPullRequestStatus: vi.fn(async () => createPullRequestStatusResult()),
    forgeOverrides: { github: createGitHubServiceStub() },
    resolveAbsoluteGitDir: vi.fn(async () => join(REPO_CWD, ".git")),
    hasOriginRemote: vi.fn(async () => false),
    runGitFetch: vi.fn(async () => ({ changes: [], error: null })),
    runGitCommand: vi.fn(async () => ({
      stdout: `${REPO_CWD}\n`,
      stderr: "",
      truncated: false,
      exitCode: 0,
      signal: null,
    })),
    getWorkspaceGitSelfHealPhaseMs: vi.fn(() => 30_000),
    createWatcherLivenessCanary: vi.fn(() => ({
      path: "",
      filterEvents: (events) => events,
      verify: vi.fn(async () => {}),
    })),
    now: () => new Date("2026-04-12T00:00:00.000Z"),
  };
}

function createService(
  options?: CreateServiceTestOptions,
  serviceOptions?: { forgeAutoRefresh?: boolean; listRunningAgentCwds?: () => string[] },
) {
  const deps = { ...buildDefaultTestServiceDeps(), ...options };
  deps.getCheckoutWorktreeState =
    options?.getCheckoutWorktreeState ??
    vi.fn(async (cwd: string) => {
      const status = await deps.getCheckoutStatus(cwd);
      if (!status.isGit) {
        throw new Error("Expected a git checkout");
      }
      return {
        isDirty: status.isDirty,
        diffStat: await deps.getCheckoutShortstat(),
      };
    });
  return new WorkspaceGitServiceImpl({
    logger: createLogger() as unknown as pino.Logger,
    paseoHome: "/tmp/paseo-test",
    deps,
    ...serviceOptions,
  });
}

async function settle(assertion: () => void): Promise<void> {
  // Observation setup resolves real filesystem paths even while the polling clock is frozen.
  // Give that I/O wall-clock time without advancing the service's polling deadlines.
  const deadline = performance.now() + 5_000;
  while (true) {
    try {
      assertion();
      return;
    } catch (failure) {
      if (performance.now() >= deadline) throw failure;
    }
    await delay(1);
    await vi.advanceTimersByTimeAsync(0);
  }
}

async function waitForRefreshesToSettle(service: WorkspaceGitServiceImpl): Promise<void> {
  await settle(() => {
    expect(service.getMetrics().workspaceRefreshInFlightCount).toBe(0);
  });
}

async function waitForObservationToSettle(
  service: WorkspaceGitServiceImpl,
  repositoryWorkspaceLinkCount: number,
): Promise<void> {
  await settle(() => {
    const metrics = service.getMetrics();
    expect(metrics.repositoryWorkspaceLinkCount).toBe(repositoryWorkspaceLinkCount);
    expect(metrics.workspaceObservationSetupInFlightCount).toBe(0);
    expect(metrics.workspaceRefreshInFlightCount).toBe(0);
  });
}

type WatchCallback = (error: Error | null, events: Array<{ path: string; type: "update" }>) => void;

function createStallingWatchSetup(watchPath: string) {
  const signals: AbortSignal[] = [];
  let acceptNext = false;
  let acceptedCallback: WatchCallback | null = null;
  const subscribe = vi.fn(
    async (directory: string, callback: WatchCallback, options?: { signal?: AbortSignal }) => {
      if (directory !== watchPath) {
        return createAsyncSubscription();
      }
      const signal = options?.signal ?? new AbortController().signal;
      signals.push(signal);
      if (acceptNext) {
        acceptNext = false;
        acceptedCallback = callback;
        return createAsyncSubscription();
      }
      return new Promise<ReturnType<typeof createAsyncSubscription>>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    },
  );
  return {
    subscribe,
    signals,
    acceptNextAttempt() {
      acceptNext = true;
    },
    failAcceptedWatcher() {
      acceptedCallback?.(new Error("accepted watcher stopped"), []);
    },
    async expectAttemptAbortedAtDeadline() {
      const signal = signals.at(-1);
      expect(signal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(WORKSPACE_GIT_WATCHER_SUBSCRIBE_TIMEOUT_MS);
      expect(signal?.aborted).toBe(true);
      expect(signal?.reason).toMatchObject({ name: "WorkspaceGitWatcherSubscriptionTimeoutError" });
    },
    async expectNextAttemptAfter(delayMs: number, service: WorkspaceGitServiceImpl) {
      const attempts = signals.length;
      await vi.advanceTimersByTimeAsync(delayMs - 1);
      await waitForRefreshesToSettle(service);
      expect(signals).toHaveLength(attempts);
      await vi.advanceTimersByTimeAsync(1);
      await settle(() => expect(signals).toHaveLength(attempts + 1));
    },
  };
}

describe("WorkspaceGitServiceImpl", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test("registerWorkspace returns a subscription without an initial snapshot contract", async () => {
    const service = createService();

    const listener = vi.fn();
    const subscription = service.registerWorkspace({ cwd: REPO_CWD }, listener);

    expect(subscription).toEqual({ unsubscribe: expect.any(Function) });
    expect("initial" in subscription).toBe(false);
    expect(listener).not.toHaveBeenCalled();
    expect(service.peekSnapshot(REPO_CWD)).toBeNull();

    subscription.unsubscribe();
    service.dispose();
  });

  test("onSnapshotUpdated emits only for observed workspace snapshots and can unsubscribe", async () => {
    const service = createService();
    const snapshotListener = vi.fn();
    const snapshotSubscription = service.onSnapshotUpdated(snapshotListener);

    await service.getSnapshot(REPO_CWD, { force: true, reason: "unobserved" });

    expect(snapshotListener).not.toHaveBeenCalled();

    const workspaceSubscription = service.registerWorkspace({ cwd: REPO_CWD }, vi.fn());
    await service.getSnapshot(REPO_CWD, { force: true, reason: "observed" });

    expect(snapshotListener).toHaveBeenCalledTimes(1);
    expect(snapshotListener).toHaveBeenCalledWith(createSnapshot(REPO_CWD));

    snapshotSubscription.unsubscribe();
    await service.getSnapshot(REPO_CWD, { force: true, reason: "after-unsubscribe" });

    expect(snapshotListener).toHaveBeenCalledTimes(1);

    workspaceSubscription.unsubscribe();
    service.dispose();
  });

  test("closed then reopened folder returns previous snapshot at once and rereads behind it", async () => {
    let branch = "main";
    const getCheckoutStatus = vi.fn(async (cwd: string) =>
      createCheckoutStatus(cwd, { currentBranch: branch }),
    );
    const service = createService({ getCheckoutStatus });
    const first = service.registerWorkspace({ cwd: REPO_CWD }, vi.fn());
    await settle(() => expect(service.peekSnapshot(REPO_CWD)?.git.currentBranch).toBe("main"));
    first.unsubscribe();
    const callsWhenClosed = getCheckoutStatus.mock.calls.length;
    branch = "feature";
    const listener = vi.fn();
    const second = service.registerWorkspace({ cwd: REPO_CWD }, listener);
    // 前回結果は列に入らず即返る(背景の読み直しが終わる前に見える)。
    expect(service.peekSnapshot(REPO_CWD)?.git.currentBranch).toBe("main");
    const immediate = await service.getSnapshot(REPO_CWD, {
      priority: "interactive",
      includeForge: false,
    });
    expect(immediate.git.currentBranch).toBe("main");
    await settle(() => expect(service.peekSnapshot(REPO_CWD)?.git.currentBranch).toBe("feature"));
    expect(getCheckoutStatus.mock.calls.length).toBeGreaterThan(callsWhenClosed);
    second.unsubscribe();
    service.dispose();
  });

  test("closed snapshot is display-only: plain getSnapshot waits and sees changes made while closed", async () => {
    const gate = createDeferred<CheckoutStatusGit>();
    let armed = false;
    let branch = "main";
    let dirty = false;
    const getCheckoutStatus = vi.fn(async (cwd: string) => {
      if (armed) {
        armed = false;
        await gate.promise;
      }
      return createCheckoutStatus(cwd, { currentBranch: branch, isDirty: dirty });
    });
    const service = createService({ getCheckoutStatus });
    const first = service.registerWorkspace({ cwd: REPO_CWD }, vi.fn());
    await settle(() => expect(service.peekSnapshot(REPO_CWD)?.git.currentBranch).toBe("main"));
    first.unsubscribe();

    // 閉じている間に変更を足す。開き直しても前回結果は表示用にだけ残す。
    branch = "feature";
    dirty = true;
    armed = true;
    const second = service.registerWorkspace({ cwd: REPO_CWD }, vi.fn());
    await settle(() => expect(service.peekSnapshot(REPO_CWD)?.git.currentBranch).toBe("main"));

    // (a) 表示用(interactive)は前回結果を即返す。
    const display = await service.getSnapshot(REPO_CWD, {
      priority: "interactive",
      includeForge: false,
    });
    expect(display.git.currentBranch).toBe("main");
    expect(display.git.isDirty).toBe(false);

    // (b) 指定なしは待って「変更あり」を返す(登録直後で初回読み直しの途中でも)。
    const plainPromise = service.getSnapshot(REPO_CWD, { includeForge: false });
    gate.resolve(createCheckoutStatus(REPO_CWD, { currentBranch: branch, isDirty: dirty }));
    const plain = await plainPromise;
    expect(plain.git.currentBranch).toBe("feature");
    expect(plain.git.isDirty).toBe(true);

    second.unsubscribe();
    service.dispose();
  }, 15000);

  test("interactive read after reopening promotes the pending reread ahead of other background work", async () => {
    const reopenedCwd = path.resolve("/tmp/reopened-promote");
    const otherCwd = path.resolve("/tmp/reopened-promote-other");
    const started: string[] = [];
    const gates = new Map<string, ReturnType<typeof createDeferred<CheckoutStatusGit>>>();
    let mode: "setup" | "fill" | "reopen" = "setup";
    const getCheckoutStatus = vi.fn((cwd: string) => {
      if (mode === "setup" && cwd === reopenedCwd) {
        return Promise.resolve(createCheckoutStatus(cwd, { currentBranch: "main" }));
      }
      if (mode === "fill") {
        // 列を埋める側と、後ろに並ぶ他フォルダはすべて gate で止める。
        started.push(cwd);
        return gates.get(cwd)!.promise;
      }
      if (mode === "reopen" && cwd === reopenedCwd) {
        started.push(cwd);
        return gates.get(cwd)!.promise;
      }
      return Promise.resolve(createCheckoutStatus(cwd));
    });
    const service = createService({ getCheckoutStatus });
    const first = service.registerWorkspace({ cwd: reopenedCwd }, vi.fn());
    await settle(() =>
      expect(service.peekSnapshot(reopenedCwd)?.git.currentBranch).toBe("main"),
    );
    first.unsubscribe();

    mode = "fill";
    const blockerCwds = Array.from({ length: WORKSPACE_GIT_REFRESH_CONCURRENCY }, (_, i) =>
      path.resolve(`/tmp/reopened-promote-blocker-${i}`),
    );
    const fillerCwds = [...blockerCwds, otherCwd, reopenedCwd];
    fillerCwds.forEach((cwd) => gates.set(cwd, createDeferred<CheckoutStatusGit>()));
    const blockers = blockerCwds.map((cwd) => service.registerWorkspace({ cwd }, vi.fn()));
    const other = service.registerWorkspace({ cwd: otherCwd }, vi.fn());
    await settle(() =>
      expect(service.getMetrics().workspaceRefreshAdmissionActiveCount).toBe(
        WORKSPACE_GIT_REFRESH_CONCURRENCY,
      ),
    );
    started.length = 0;

    // 開き直す。背景の読み直しは列が埋まっている間は通常列に並ぶ(まだ始まらない)。
    mode = "reopen";
    const second = service.registerWorkspace({ cwd: reopenedCwd }, vi.fn());
    await settle(() =>
      expect(service.peekSnapshot(reopenedCwd)?.git.currentBranch).toBe("main"),
    );
    expect(started).not.toContain(reopenedCwd);

    // 表示(interactive)は前回結果を即返しつつ、待っている読み直しを緊急列へ上げる。
    const display = await service.getSnapshot(reopenedCwd, {
      priority: "interactive",
      includeForge: false,
    });
    expect(display.git.currentBranch).toBe("main");

    // 空きが出たら、他フォルダの背景読み直しより先にこのフォルダの読み直しが始まる。
    gates.get(blockerCwds[0]!)!.resolve(createCheckoutStatus(blockerCwds[0]!));
    await settle(() => expect(started).toContain(reopenedCwd));
    expect(started.indexOf(reopenedCwd)).toBeLessThan(
      started.indexOf(otherCwd) === -1 ? Number.POSITIVE_INFINITY : started.indexOf(otherCwd),
    );

    gates.get(reopenedCwd)!.resolve(createCheckoutStatus(reopenedCwd, { currentBranch: "feature" }));
    await settle(() =>
      expect(service.peekSnapshot(reopenedCwd)?.git.currentBranch).toBe("feature"),
    );
    for (const gate of gates.values()) {
      gate.resolve(createCheckoutStatus(REPO_CWD));
    }
    second.unsubscribe();
    other.unsubscribe();
    blockers.forEach((sub) => sub.unsubscribe());
    service.dispose();
  }, 15000);

  test("closed-only background reread does not block an interactive read of another folder", async () => {
    const backgroundCwd = path.resolve("/tmp/background-closed");
    const interactiveCwd = path.resolve("/tmp/interactive-open");
    const gates = new Map<string, ReturnType<typeof createDeferred<CheckoutStatusGit>>>();
    const started: string[] = [];
    let backgroundBranch = "main";
    const getCheckoutStatus = vi.fn((cwd: string) => {
      if (cwd === backgroundCwd && backgroundBranch === "feature-pending") {
        started.push(cwd);
        const gate = gates.get(cwd) ?? createDeferred<CheckoutStatusGit>();
        gates.set(cwd, gate);
        return gate.promise;
      }
      if (gates.has(cwd)) {
        started.push(cwd);
        return gates.get(cwd)!.promise;
      }
      if (cwd === backgroundCwd) {
        return Promise.resolve(createCheckoutStatus(cwd, { currentBranch: backgroundBranch }));
      }
      if (cwd === interactiveCwd) {
        started.push(cwd);
        return Promise.resolve(createCheckoutStatus(cwd, { currentBranch: "interactive-branch" }));
      }
      return Promise.resolve(createCheckoutStatus(cwd));
    });
    const service = createService({ getCheckoutStatus });
    const first = service.registerWorkspace({ cwd: backgroundCwd }, vi.fn());
    await settle(() =>
      expect(service.peekSnapshot(backgroundCwd)?.git.currentBranch).toBe("main"),
    );
    first.unsubscribe();

    backgroundBranch = "feature-pending";
    const blockerCwds = Array.from({ length: WORKSPACE_GIT_REFRESH_CONCURRENCY }, (_, i) =>
      path.resolve(`/tmp/background-blocker-${i}`),
    );
    const blockerGates = blockerCwds.map(() => createDeferred<CheckoutStatusGit>());
    blockerCwds.forEach((c, i) => gates.set(c, blockerGates[i]!));
    const blockers = blockerCwds.map((cwd) => service.registerWorkspace({ cwd }, vi.fn()));
    await settle(() =>
      expect(service.getMetrics().workspaceRefreshAdmissionActiveCount).toBe(
        WORKSPACE_GIT_REFRESH_CONCURRENCY,
      ),
    );
    // 背景の読み直しは列が埋まっている間は通常優先で待つ。interactiveな読み取りは先に通る。
    const second = service.registerWorkspace({ cwd: backgroundCwd }, vi.fn());
    expect(service.peekSnapshot(backgroundCwd)?.git.currentBranch).toBe("main");
    const interactivePromise = service.getSnapshot(interactiveCwd, {
      priority: "interactive",
      includeForge: false,
    });
    // 空きが出たとき urgent(interactive)が通常の背景読み直しより先に始まる。
    blockerGates[0]!.resolve(createCheckoutStatus(blockerCwds[0]!));
    await settle(() => expect(started).toContain(interactiveCwd));
    // 背景がinteractiveより先に始まっていたら失敗として順序を残す。
    expect(started.indexOf(interactiveCwd)).toBeLessThan(
      started.indexOf(backgroundCwd) === -1 ? Number.POSITIVE_INFINITY : started.indexOf(backgroundCwd),
    );
    await expect(interactivePromise).resolves.toMatchObject({
      cwd: interactiveCwd,
      git: { currentBranch: "interactive-branch" },
    });
    for (const gate of gates.values()) {
      gate.resolve(createCheckoutStatus(backgroundCwd, { currentBranch: "feature" }));
    }
    await settle(() =>
      expect(service.peekSnapshot(backgroundCwd)?.git.currentBranch).toBe("feature"),
    );
    second.unsubscribe();
    blockers.forEach((s) => s.unsubscribe());
    service.dispose();
  }, 15000);

  test("initial refresh skips the forge read; the poll behind it fills it in", async () => {
    const getPullRequestStatus = vi.fn(async () => createPullRequestStatusResult());
    const service = createService({ getPullRequestStatus });
    const sub = service.registerWorkspace({ cwd: REPO_CWD }, vi.fn());
    await settle(() => expect(service.peekSnapshot(REPO_CWD)).not.toBeNull());
    expect(getPullRequestStatus).not.toHaveBeenCalled();
    sub.unsubscribe();
    service.dispose();
  });

  test("closing a workspace drops its queued initial refresh", async () => {
    const cwds = Array.from({ length: WORKSPACE_GIT_REFRESH_CONCURRENCY + 1 }, (_, i) =>
      path.resolve(`/tmp/queued-init-${i}`),
    );
    const gates = new Map(cwds.map((c) => [c, createDeferred<CheckoutStatusGit>()]));
    const started: string[] = [];
    const getCheckoutStatus = vi.fn((cwd: string) => {
      started.push(cwd);
      const g = gates.get(cwd);
      return g ? g.promise : Promise.resolve(createCheckoutStatus(cwd));
    });
    const service = createService({ getCheckoutStatus });
    const subs = cwds.map((cwd) => service.registerWorkspace({ cwd }, vi.fn()));
    await settle(() =>
      expect(service.getMetrics().workspaceRefreshAdmissionActiveCount).toBe(
        WORKSPACE_GIT_REFRESH_CONCURRENCY,
      ),
    );
    const last = cwds[cwds.length - 1]!;
    subs[subs.length - 1]!.unsubscribe();
    for (const g of gates.values()) g.resolve(createCheckoutStatus(REPO_CWD));
    await settle(() => expect(service.peekSnapshot(cwds[0]!)).not.toBeNull());
    expect(service.peekSnapshot(last)).toBeNull();
    expect(started).not.toContain(last);
    subs.forEach((s) => s.unsubscribe());
    service.dispose();
  });

  test("initial refresh is filled in by the forge poll that starts behind it", async () => {
    let onStatus: ((status: never) => void) | null = null;
    const github: ForgeService = {
      ...createGitHubServiceStub(),
      retainCurrentPullRequestStatusPoll: (input) => {
        onStatus = input.onStatus as unknown as (status: never) => void;
        queueMicrotask(() =>
          input.onStatus?.({
            url: "https://github.com/acme/repo/pull/123",
            title: "Update feature",
            state: "open",
            baseRefName: "main",
            headRefName: "feature",
            isMerged: false,
            mergeable: "unknown",
            checks: [],
            checksStatus: "none",
            reviewDecision: "none",
          }),
        );
        return { unsubscribe: () => {} };
      },
    };
    const getPullRequestStatus = vi.fn(async () => createPullRequestStatusResult());
    const service = ((): WorkspaceGitServiceImpl => {
      const deps = {
        ...buildDefaultTestServiceDeps(),
        getPullRequestStatus,
        forgeOverrides: { github },
      };
      return new WorkspaceGitServiceImpl({
        logger: createLogger() as unknown as pino.Logger,
        paseoHome: "/tmp/paseo-test",
        deps,
      });
    })();
    const sub = service.registerWorkspace({ cwd: REPO_CWD }, vi.fn());
    await settle(() =>
      expect(service.peekSnapshot(REPO_CWD)?.forge.pullRequest?.url).toBe(
        "https://github.com/acme/repo/pull/123",
      ),
    );
    expect(onStatus).not.toBeNull();
    expect(getPullRequestStatus).not.toHaveBeenCalled();
    sub.unsubscribe();
    service.dispose();
  });

  test("closing then re-registering the same workspace keeps the new initial refresh", async () => {
    const target = path.resolve("/tmp/re-register-target");
    const cwds = [REPO_CWD, target];
    const gates = new Map(cwds.map((c) => [c, createDeferred<CheckoutStatusGit>()]));
    const started: string[] = [];
    const getCheckoutStatus = vi.fn((cwd: string) => {
      started.push(cwd);
      const g = gates.get(cwd);
      return g ? g.promise : Promise.resolve(createCheckoutStatus(cwd));
    });
    const service = createService({ getCheckoutStatus });
    const blockerCwds = Array.from({ length: WORKSPACE_GIT_REFRESH_CONCURRENCY }, (_, i) =>
      path.resolve(`/tmp/re-register-blocker-${i}`),
    );
    blockerCwds.forEach((c) => gates.set(c, createDeferred<CheckoutStatusGit>()));
    const blockers = blockerCwds.map((cwd) => service.registerWorkspace({ cwd }, vi.fn()));
    await settle(() =>
      expect(service.getMetrics().workspaceRefreshAdmissionActiveCount).toBe(
        WORKSPACE_GIT_REFRESH_CONCURRENCY,
      ),
    );
    const first = service.registerWorkspace({ cwd: target }, vi.fn());
    first.unsubscribe();
    const second = service.registerWorkspace({ cwd: target }, vi.fn());
    for (const g of gates.values()) g.resolve(createCheckoutStatus(REPO_CWD));
    await settle(() => expect(service.peekSnapshot(target)).not.toBeNull());
    expect(started.filter((c) => c === target)).toHaveLength(1);
    second.unsubscribe();
    blockers.forEach((b) => b.unsubscribe());
    service.dispose();
  });

  test("a queued refresh dropped on close settles its getSnapshot waiter", async () => {
    const cwds = Array.from({ length: WORKSPACE_GIT_REFRESH_CONCURRENCY + 1 }, (_, i) =>
      path.resolve(`/tmp/shared-waiter-${i}`),
    );
    const gates = new Map(cwds.map((c) => [c, createDeferred<CheckoutStatusGit>()]));
    const getCheckoutStatus = vi.fn((cwd: string) => {
      const g = gates.get(cwd);
      return g ? g.promise : Promise.resolve(createCheckoutStatus(cwd));
    });
    const service = createService({ getCheckoutStatus });
    const subs = cwds.map((cwd) => service.registerWorkspace({ cwd }, vi.fn()));
    await settle(() =>
      expect(service.getMetrics().workspaceRefreshAdmissionActiveCount).toBe(
        WORKSPACE_GIT_REFRESH_CONCURRENCY,
      ),
    );
    const last = cwds[cwds.length - 1]!;
    const waiter = service.getSnapshot(last, { force: true, reason: "shared-waiter-test" });
    subs[subs.length - 1]!.unsubscribe();
    await expect(waiter).resolves.toMatchObject({ cwd: last });
    for (const g of gates.values()) g.resolve(createCheckoutStatus(REPO_CWD));
    subs.forEach((s) => s.unsubscribe());
    service.dispose();
  });

  test("getSnapshot populates github pull request state in the runtime snapshot", async () => {
    const getPullRequestStatus = vi.fn(async () =>
      createPullRequestStatusResult({
        status: {
          url: "https://github.com/acme/repo/pull/999",
          title: "Ship runtime centralization",
          state: "open",
          baseRefName: "main",
          headRefName: "workspace-git-service",
          isMerged: false,
        },
      }),
    );

    const service = createService({
      getPullRequestStatus,
      now: () => new Date("2026-04-12T02:03:04.000Z"),
    });

    await expect(service.getSnapshot(REPO_CWD)).resolves.toEqual(
      createSnapshot(REPO_CWD, {
        forge: {
          pullRequest: {
            url: "https://github.com/acme/repo/pull/999",
            title: "Ship runtime centralization",
            state: "open",
            baseRefName: "main",
            headRefName: "workspace-git-service",
            isMerged: false,
          },
        },
      }),
    );
    expect(getPullRequestStatus).toHaveBeenCalledTimes(1);

    service.dispose();
  });

  test("getSnapshot does not probe isAuthenticated for a forge adapter that never throws from it", async () => {
    const gitlabIsAuthenticated = vi.fn(async () => false);
    const gitlabStub: ForgeService = {
      ...createGitHubServiceStub(),
      isAuthenticated: gitlabIsAuthenticated,
      authProbeCanThrow: undefined,
    };
    const getPullRequestStatus = vi.fn(async () => createPullRequestStatusResult());

    const service = createService({
      getCheckoutStatus: vi.fn(async (cwd: string) =>
        createCheckoutStatus(cwd, { remoteUrl: "https://gitlab.com/acme/repo.git" }),
      ),
      getPullRequestStatus,
      forgeOverrides: { gitlab: gitlabStub },
    });

    await service.getSnapshot(REPO_CWD);

    expect(gitlabIsAuthenticated).not.toHaveBeenCalled();
    expect(getPullRequestStatus).toHaveBeenCalledTimes(1);

    service.dispose();
  });

  test("getSnapshot keeps plain git classification when shortstat lookup fails", async () => {
    const getCheckoutShortstat = vi.fn(async () => {
      throw new Error(
        "Missing Paseo worktree base metadata: /tmp/repo/.git/worktrees/feature/paseo/worktree.json",
      );
    });
    const service = createService({
      getCheckoutStatus: vi.fn(async (cwd: string) =>
        createCheckoutStatus(cwd, {
          repoRoot: cwd,
          currentBranch: "feature/worktree",
          isPaseoOwnedWorktree: false,
          mainRepoRoot: "/tmp/main-repo",
        }),
      ),
      getCheckoutShortstat,
    });

    await expect(service.getSnapshot(REPO_CWD)).resolves.toEqual(
      createSnapshot(REPO_CWD, {
        git: {
          repoRoot: REPO_CWD,
          currentBranch: "feature/worktree",
          isPaseoOwnedWorktree: false,
          mainRepoRoot: "/tmp/main-repo",
          diffStat: null,
        },
      }),
    );
  });

  test("non-forced workspace refresh does not reload GitHub or emit when state is unchanged", async () => {
    let nowMs = Date.parse("2026-04-12T00:00:00.000Z");
    const getPullRequestStatus = vi.fn(async () => createPullRequestStatusResult());
    const service = createService({
      getPullRequestStatus,
      now: () => new Date(nowMs),
    });
    const listener = vi.fn();
    await service.getSnapshot(REPO_CWD);
    const subscription = service.registerWorkspace({ cwd: REPO_CWD }, listener);

    nowMs += 3_000;
    await service.refresh(REPO_CWD);

    expect(getPullRequestStatus).toHaveBeenCalledTimes(1);
    expect(listener).not.toHaveBeenCalled();

    subscription.unsubscribe();
    service.dispose();
  });

  test("cold getSnapshot calls share one workspace target setup and cache the snapshot", async () => {
    const checkoutStatusDeferred = createDeferred<CheckoutStatusGit>();
    const getCheckoutStatus = vi.fn(async () => checkoutStatusDeferred.promise);
    const getPullRequestStatus = vi.fn(async () => createPullRequestStatusResult());
    const resolveAbsoluteGitDir = vi.fn(async () => join(REPO_CWD, ".git"));

    const service = createService({
      getCheckoutStatus,
      getPullRequestStatus,
      resolveAbsoluteGitDir,
    });

    const firstSnapshotPromise = service.getSnapshot(REPO_CWD);
    const secondSnapshotPromise = service.getSnapshot(join(REPO_CWD, "."));
    await vi.waitFor(() => {
      expect(getCheckoutStatus).toHaveBeenCalledTimes(1);
    });
    expect(getPullRequestStatus).toHaveBeenCalledTimes(0);
    expect(resolveAbsoluteGitDir).toHaveBeenCalledTimes(0);

    checkoutStatusDeferred.resolve(createCheckoutStatus(REPO_CWD));

    await expect(Promise.all([firstSnapshotPromise, secondSnapshotPromise])).resolves.toEqual([
      createSnapshot(REPO_CWD),
      createSnapshot(REPO_CWD),
    ]);

    expect(getCheckoutStatus).toHaveBeenCalledTimes(1);
    expect(getPullRequestStatus).toHaveBeenCalledTimes(1);
    expect(resolveAbsoluteGitDir).toHaveBeenCalledTimes(0);
    expect(service.peekSnapshot(REPO_CWD)).toEqual(createSnapshot(REPO_CWD));

    await expect(service.getSnapshot(REPO_CWD)).resolves.toEqual(createSnapshot(REPO_CWD));
    expect(getCheckoutStatus).toHaveBeenCalledTimes(1);
    expect(getPullRequestStatus).toHaveBeenCalledTimes(1);

    service.dispose();
  });

  test("bounds refresh generations and re-enqueues hot workspace successors fairly", async () => {
    const hotCwds = Array.from({ length: WORKSPACE_GIT_REFRESH_CONCURRENCY }, (_, index) =>
      path.resolve(`/tmp/hot-repo-${index}`),
    );
    const fifthCwd = path.resolve("/tmp/fifth-repo");
    const firstReadGates = new Map(
      [...hotCwds, fifthCwd].map((cwd) => [cwd, createDeferred<CheckoutStatusGit>()]),
    );
    const pendingFirstReads = new Set(firstReadGates.keys());
    const startedReads: string[] = [];
    const getCheckoutStatus = vi.fn((cwd: string) => {
      startedReads.push(cwd);
      const firstRead = firstReadGates.get(cwd);
      if (firstRead && pendingFirstReads.delete(cwd)) {
        return firstRead.promise;
      }
      return Promise.resolve(createCheckoutStatus(cwd, { currentBranch: "successor" }));
    });
    const service = createService({ getCheckoutStatus });

    const hotInitialReads = hotCwds.map((cwd) => service.getSnapshot(cwd, { includeForge: false }));
    await vi.waitFor(() => {
      expect(startedReads).toEqual(hotCwds);
    });

    const fifthRead = service.getSnapshot(fifthCwd, { includeForge: false });
    const hotSuccessorReads = hotCwds.map((cwd) =>
      service.getSnapshot(cwd, {
        force: true,
        includeForge: false,
        reason: "hot-successor",
      }),
    );
    expect(service.getMetrics()).toMatchObject({
      workspaceRefreshAdmissionActiveCount: WORKSPACE_GIT_REFRESH_CONCURRENCY,
      workspaceRefreshAdmissionPendingCount: 1,
      workspaceRefreshQueuedCount: WORKSPACE_GIT_REFRESH_CONCURRENCY,
    });

    firstReadGates.get(hotCwds[0])?.resolve(createCheckoutStatus(hotCwds[0]));
    await vi.waitFor(() => {
      expect(startedReads).toContain(fifthCwd);
    });
    expect(startedReads.filter((cwd) => cwd === hotCwds[0])).toHaveLength(1);

    for (const [cwd, gate] of firstReadGates) {
      gate.resolve(createCheckoutStatus(cwd));
    }
    await Promise.all([...hotInitialReads, fifthRead, ...hotSuccessorReads]);

    for (const cwd of hotCwds) {
      expect(startedReads.filter((startedCwd) => startedCwd === cwd)).toHaveLength(2);
    }
    expect(startedReads.filter((cwd) => cwd === fifthCwd)).toHaveLength(1);

    service.dispose();
  });

  test("bounds workspace observation setup pipelines", async () => {
    const cwds = Array.from(
      { length: WORKSPACE_GIT_OBSERVATION_SETUP_CONCURRENCY + 2 },
      (_, index) => `/tmp/observation-repo-${index}`,
    );
    const setupGate = createDeferred<void>();
    let activeSetups = 0;
    let maxActiveSetups = 0;
    const subscribe = vi.fn(async () => {
      activeSetups += 1;
      maxActiveSetups = Math.max(maxActiveSetups, activeSetups);
      await setupGate.promise;
      activeSetups -= 1;
      return createAsyncSubscription();
    });
    const runGitCommand = vi.fn(async (_args: string[], options: { cwd: string }) => ({
      stdout: `${options.cwd}\n`,
      stderr: "",
      truncated: false,
      exitCode: 0,
      signal: null,
    }));
    const service = createService({ subscribe, runGitCommand });

    await Promise.all(cwds.map((cwd) => service.getSnapshot(cwd, { includeForge: false })));
    const subscriptions = cwds.map((cwd) => service.registerWorkspace({ cwd }, vi.fn()));

    await vi.waitFor(() => {
      expect(subscribe).toHaveBeenCalledTimes(WORKSPACE_GIT_OBSERVATION_SETUP_CONCURRENCY);
    });
    expect(maxActiveSetups).toBe(WORKSPACE_GIT_OBSERVATION_SETUP_CONCURRENCY);
    expect(service.getMetrics()).toMatchObject({
      workspaceObservationSetupAdmissionActiveCount: WORKSPACE_GIT_OBSERVATION_SETUP_CONCURRENCY,
      workspaceObservationSetupAdmissionPendingCount: 2,
    });

    setupGate.resolve();
    await vi.waitFor(() => {
      expect(service.getMetrics().workspaceObservationSetupInFlightCount).toBe(0);
    });
    expect(maxActiveSetups).toBe(WORKSPACE_GIT_OBSERVATION_SETUP_CONCURRENCY);

    for (const subscription of subscriptions) {
      subscription.unsubscribe();
    }
    service.dispose();
  });

  test("watcher subscription deadlines release observation admission slots", async () => {
    const cwds = Array.from(
      { length: WORKSPACE_GIT_OBSERVATION_SETUP_CONCURRENCY + 2 },
      (_, index) => path.resolve(`/tmp/deadline-repo-${index}`),
    );
    const stalledSubscriptions = Array.from(
      { length: WORKSPACE_GIT_OBSERVATION_SETUP_CONCURRENCY },
      () => createDeferred<ReturnType<typeof createAsyncSubscription>>(),
    );
    const subscribedPaths: string[] = [];
    const subscribe = vi.fn((watchPath: string) => {
      subscribedPaths.push(watchPath);
      const stalled = stalledSubscriptions.shift();
      return stalled?.promise ?? Promise.resolve(createAsyncSubscription());
    });
    const runGitCommand = vi.fn(async (_args: string[], options: { cwd: string }) => ({
      stdout: `${options.cwd}\n`,
      stderr: "",
      truncated: false,
      exitCode: 0,
      signal: null,
    }));
    const service = createService({ subscribe, runGitCommand });

    await Promise.all(cwds.map((cwd) => service.getSnapshot(cwd, { includeForge: false })));
    const subscriptions = cwds.map((cwd) => service.registerWorkspace({ cwd }, vi.fn()));

    await vi.waitFor(() => {
      expect(subscribe).toHaveBeenCalledTimes(WORKSPACE_GIT_OBSERVATION_SETUP_CONCURRENCY);
    });

    await vi.advanceTimersByTimeAsync(WORKSPACE_GIT_WATCHER_SUBSCRIBE_TIMEOUT_MS);
    await vi.waitFor(() => {
      expect(subscribedPaths).toEqual(expect.arrayContaining(cwds));
      expect(service.getMetrics().workspaceObservationSetupInFlightCount).toBe(0);
    });

    for (const subscription of subscriptions) {
      subscription.unsubscribe();
    }
    service.dispose();
  });

  test("dispose settles queued refresh and observation work and cleans late watchers", async () => {
    const cwds = Array.from({ length: WORKSPACE_GIT_REFRESH_CONCURRENCY + 1 }, (_, index) =>
      path.resolve(`/tmp/dispose-repo-${index}`),
    );
    const refreshGates = new Map(cwds.map((cwd) => [cwd, createDeferred<CheckoutStatusGit>()]));
    const getCheckoutStatus = vi.fn((cwd: string) => {
      const gate = refreshGates.get(cwd);
      if (!gate) {
        throw new Error(`Unexpected cwd: ${cwd}`);
      }
      return gate.promise;
    });
    const watcherGates = Array.from({ length: WORKSPACE_GIT_OBSERVATION_SETUP_CONCURRENCY }, () =>
      createDeferred<ReturnType<typeof createAsyncSubscription>>(),
    );
    const lateSubscriptions = watcherGates.map(() => createAsyncSubscription());
    const lateUnsubscribes = lateSubscriptions.map(({ unsubscribe }) => unsubscribe);
    const subscribe = vi.fn(
      () => watcherGates[subscribe.mock.calls.length - 1]?.promise ?? Promise.reject(),
    );
    const runGitCommand = vi.fn(async (_args: string[], options: { cwd: string }) => ({
      stdout: `${options.cwd}\n`,
      stderr: "",
      truncated: false,
      exitCode: 0,
      signal: null,
    }));
    const service = createService({ getCheckoutStatus, subscribe, runGitCommand });

    cwds.forEach((cwd) => service.registerWorkspace({ cwd }, vi.fn()));
    await vi.waitFor(() => {
      expect(service.getMetrics()).toMatchObject({
        workspaceRefreshAdmissionActiveCount: WORKSPACE_GIT_REFRESH_CONCURRENCY,
        workspaceRefreshAdmissionPendingCount: 1,
        workspaceObservationSetupAdmissionActiveCount: WORKSPACE_GIT_OBSERVATION_SETUP_CONCURRENCY,
        workspaceObservationSetupAdmissionPendingCount:
          cwds.length - WORKSPACE_GIT_OBSERVATION_SETUP_CONCURRENCY,
      });
    });
    const queuedRefreshSettlement = service.getSnapshot(cwds.at(-1)!).then(
      () => ({ status: "fulfilled" as const, error: null }),
      (error: unknown) => ({ status: "rejected" as const, error }),
    );

    service.dispose();

    await expect(queuedRefreshSettlement).resolves.toMatchObject({
      status: "rejected",
      error: { name: "AbortError" },
    });
    await vi.waitFor(() => {
      expect(service.getMetrics()).toMatchObject({
        workspaceRefreshAdmissionPendingCount: 0,
        workspaceObservationSetupAdmissionActiveCount: 0,
        workspaceObservationSetupAdmissionPendingCount: 0,
      });
    });
    expect(subscribe).toHaveBeenCalledTimes(WORKSPACE_GIT_OBSERVATION_SETUP_CONCURRENCY);

    watcherGates.forEach((gate, index) => gate.resolve(lateSubscriptions[index]!));
    refreshGates.forEach((gate, cwd) => gate.resolve(createCheckoutStatus(cwd)));
    await vi.waitFor(() => {
      for (const unsubscribe of lateUnsubscribes) {
        expect(unsubscribe).toHaveBeenCalledTimes(1);
      }
      expect(service.getMetrics().workspaceRefreshAdmissionActiveCount).toBe(0);
    });
  });

  test("cleans a watcher subscription that resolves after its deadline", async () => {
    const lateWatcher = createDeferred<ReturnType<typeof createAsyncSubscription>>();
    const lateSubscription = createAsyncSubscription();
    const subscribe = vi
      .fn()
      .mockImplementationOnce(() => lateWatcher.promise)
      .mockResolvedValue(createAsyncSubscription());
    const service = createService({ subscribe });

    await service.getSnapshot(REPO_CWD, { includeForge: false });
    const workspaceSubscription = service.registerWorkspace({ cwd: REPO_CWD }, vi.fn());
    await vi.waitFor(() => {
      expect(subscribe).toHaveBeenCalledTimes(1);
    });

    await vi.advanceTimersByTimeAsync(WORKSPACE_GIT_WATCHER_SUBSCRIBE_TIMEOUT_MS);
    await vi.waitFor(() => {
      expect(service.getMetrics().workspaceObservationSetupInFlightCount).toBe(0);
    });
    lateWatcher.resolve(lateSubscription);

    await vi.waitFor(() => {
      expect(lateSubscription.unsubscribe).toHaveBeenCalledTimes(1);
    });
    workspaceSubscription.unsubscribe();
    service.dispose();
    expect(lateSubscription.unsubscribe).toHaveBeenCalledTimes(1);
  });

  test("rejects new work after disposal", async () => {
    const getCheckoutSnapshotFacts = vi.fn(async (cwd: string) => createCheckoutSnapshotFacts(cwd));
    const runGitCommand = vi.fn();
    const service = createService({ getCheckoutSnapshotFacts, runGitCommand });

    service.dispose();

    expect(() => service.registerWorkspace({ cwd: REPO_CWD }, vi.fn())).toThrow(
      "WorkspaceGitService is disposed",
    );
    await expect(service.getSnapshot(REPO_CWD)).rejects.toThrow("WorkspaceGitService is disposed");
    await expect(service.refresh(REPO_CWD)).rejects.toThrow("WorkspaceGitService is disposed");
    await expect(service.requestWorkingTreeWatch(REPO_CWD, vi.fn())).rejects.toThrow(
      "WorkspaceGitService is disposed",
    );
    expect(() => service.scheduleRefreshForCwd(REPO_CWD)).toThrow(
      "WorkspaceGitService is disposed",
    );
    expect(() => service.onWorkspaceStateMayHaveChanged(REPO_CWD)).toThrow(
      "WorkspaceGitService is disposed",
    );
    expect(() => service.invalidateForge(REPO_CWD)).toThrow("WorkspaceGitService is disposed");
    expect(getCheckoutSnapshotFacts).not.toHaveBeenCalled();
    expect(runGitCommand).not.toHaveBeenCalled();
  });

  test("multiple listeners on the same workspace share one observation setup", async () => {
    const getPullRequestStatus = vi.fn(async () => createPullRequestStatusResult());
    const getCheckoutSnapshotFacts = vi.fn(async (cwd: string) => createCheckoutSnapshotFacts(cwd));
    const resolveAbsoluteGitDir = vi.fn(async () => join(REPO_CWD, ".git"));

    let nowMs = Date.parse("2026-04-12T00:00:00.000Z");
    const service = createService({
      getCheckoutSnapshotFacts,
      getPullRequestStatus,
      resolveAbsoluteGitDir,
      now: () => new Date(nowMs),
    });

    const first = service.registerWorkspace({ cwd: REPO_CWD }, vi.fn());
    const second = service.registerWorkspace({ cwd: REPO_CWD }, vi.fn());
    await flushPromises();

    expect(getPullRequestStatus).toHaveBeenCalledTimes(0);
    expect(getCheckoutSnapshotFacts).toHaveBeenCalledTimes(1);
    expect(resolveAbsoluteGitDir).toHaveBeenCalledTimes(0);

    first.unsubscribe();
    second.unsubscribe();
    service.dispose();
  });

  test("equivalent cwd strings share one workspace target across service entry points", async () => {
    const getPullRequestStatus = vi.fn(async () => createPullRequestStatusResult());
    const resolveAbsoluteGitDir = vi.fn(async () => join(REPO_CWD, ".git"));

    let nowMs = Date.parse("2026-04-12T00:00:00.000Z");
    const service = createService({
      getPullRequestStatus,
      resolveAbsoluteGitDir,
      now: () => new Date(nowMs),
    });

    const subscription = service.registerWorkspace({ cwd: join(REPO_CWD, ".") }, vi.fn());

    await expect(service.getSnapshot(join(REPO_CWD, "."))).resolves.toEqual(
      createSnapshot(REPO_CWD),
    );
    expect(service.peekSnapshot(REPO_CWD)).toEqual(createSnapshot(REPO_CWD));

    nowMs += 3_000;
    await service.refresh(REPO_CWD);
    await expect(service.getSnapshot(join(REPO_CWD, "."))).resolves.toEqual(
      createSnapshot(REPO_CWD),
    );

    expect(getPullRequestStatus).toHaveBeenCalledTimes(1);
    expect(resolveAbsoluteGitDir).toHaveBeenCalledTimes(0);

    subscription.unsubscribe();
    service.dispose();
  });

  test("repo-level fetch intervals are shared for workspaces in the same repo", async () => {
    const firstFetch = createDeferred<void>();
    const runGitFetch = vi.fn(async () => {
      await firstFetch.promise;
      return {
        changes: [{ kind: "moved" as const, ref: "origin/main", beforeOid: "a", afterOid: "b" }],
        error: null,
      };
    });
    const hasOriginRemote = vi.fn(async () => true);
    const getCheckoutSnapshotFacts = vi.fn(async (cwd: string) => ({
      ...createCheckoutSnapshotFacts(cwd),
      gitCommonDir: join(REPO_CWD, ".git"),
      absoluteGitDir: join(REPO_CWD, ".git"),
    }));
    const getCheckoutRefDerivedState = vi.fn(async (_cwd, facts, current) => ({
      ...current,
      upstreamStatus: facts.upstreamStatus,
    }));
    const resolveAbsoluteGitDir = vi.fn(async () => join(REPO_CWD, ".git"));

    const service = createService({
      getCheckoutSnapshotFacts,
      getCheckoutRefDerivedState,
      resolveAbsoluteGitDir,
      hasOriginRemote,
      runGitFetch,
    });

    const first = service.registerWorkspace({ cwd: REPO_CWD }, vi.fn());
    const second = service.registerWorkspace(
      { cwd: join(REPO_CWD, "packages", "server") },
      vi.fn(),
    );
    await vi.waitFor(() => {
      expect(getCheckoutSnapshotFacts).toHaveBeenCalledTimes(2);
      expect(runGitFetch).toHaveBeenCalledTimes(1);
      expect(service.getMetrics().workspaceRefreshInFlightCount).toBe(0);
    });

    expect(resolveAbsoluteGitDir).toHaveBeenCalledTimes(0);
    expect(hasOriginRemote).toHaveBeenCalledTimes(0);
    expect(runGitFetch).toHaveBeenCalledTimes(1);

    firstFetch.resolve();
    await flushPromises();
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => {
      expect(getCheckoutSnapshotFacts).toHaveBeenCalledTimes(2);
      expect(getCheckoutRefDerivedState).toHaveBeenCalledTimes(2);
    });

    await vi.advanceTimersByTimeAsync(180_000);
    await flushPromises();

    expect(runGitFetch).toHaveBeenCalledTimes(2);

    first.unsubscribe();
    second.unsubscribe();
    service.dispose();
  });

  test("remote ref name drift outside the fetch interval takes the structural fallback", async () => {
    const runGitFetch = vi
      .fn()
      .mockResolvedValueOnce({
        changes: [],
        nonRemoteRefsChanged: false,
        remoteRefs: new Set(["origin/main"]),
        error: null,
      })
      .mockResolvedValueOnce({
        changes: [],
        nonRemoteRefsChanged: false,
        remoteRefs: new Set(["origin/main", "origin/new"]),
        error: null,
      });
    const getCheckoutSnapshotFacts = vi.fn(async (cwd: string) => ({
      ...createCheckoutSnapshotFacts(cwd),
      gitCommonDir: join(REPO_CWD, ".git"),
      absoluteGitDir: join(REPO_CWD, ".git"),
    }));
    const service = createService({
      getCheckoutSnapshotFacts,
      resolveAbsoluteGitDir: vi.fn(async () => join(REPO_CWD, ".git")),
      hasOriginRemote: vi.fn(async () => true),
      runGitFetch,
    });
    const first = service.registerWorkspace({ cwd: REPO_CWD }, vi.fn());
    const second = service.registerWorkspace(
      { cwd: join(REPO_CWD, "packages", "server") },
      vi.fn(),
    );
    await vi.waitFor(() => {
      expect(runGitFetch).toHaveBeenCalledTimes(1);
      expect(service.getMetrics().fetchInFlightCount).toBe(0);
      expect(getCheckoutSnapshotFacts).toHaveBeenCalledTimes(2);
    });
    getCheckoutSnapshotFacts.mockClear();

    await vi.advanceTimersByTimeAsync(180_000);
    await vi.waitFor(() => {
      expect(runGitFetch).toHaveBeenCalledTimes(2);
    });
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => {
      expect(getCheckoutSnapshotFacts).toHaveBeenCalledTimes(2);
    });

    first.unsubscribe();
    second.unsubscribe();
    service.dispose();
  });

  test.each([
    {
      name: "an added remote ref",
      result: {
        changes: [{ kind: "added" as const, ref: "origin/new", afterOid: "b" }],
        error: null,
      },
    },
    {
      name: "a deleted remote ref",
      result: {
        changes: [{ kind: "deleted" as const, ref: "origin/main", beforeOid: "a" }],
        error: null,
      },
    },
    {
      name: "a concurrent local ref change",
      result: { changes: [], nonRemoteRefsChanged: true, error: null },
    },
  ])("$name takes the repository-wide structural fallback", async ({ result }) => {
    const releaseFetch = createDeferred<void>();
    const getCheckoutSnapshotFacts = vi.fn(async (cwd: string) => ({
      ...createCheckoutSnapshotFacts(cwd),
      gitCommonDir: join(REPO_CWD, ".git"),
      absoluteGitDir: join(REPO_CWD, ".git"),
    }));
    const getCheckoutRefDerivedState = vi.fn();
    const service = createService({
      getCheckoutSnapshotFacts,
      getCheckoutRefDerivedState,
      resolveAbsoluteGitDir: vi.fn(async () => join(REPO_CWD, ".git")),
      hasOriginRemote: vi.fn(async () => true),
      runGitFetch: vi.fn(async () => {
        await releaseFetch.promise;
        return result;
      }),
    });
    const first = service.registerWorkspace({ cwd: REPO_CWD }, vi.fn());
    const second = service.registerWorkspace(
      { cwd: join(REPO_CWD, "packages", "server") },
      vi.fn(),
    );
    await vi.waitFor(() => {
      expect(getCheckoutSnapshotFacts).toHaveBeenCalledTimes(2);
    });

    releaseFetch.resolve();
    await flushPromises();
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => {
      expect(getCheckoutSnapshotFacts).toHaveBeenCalledTimes(4);
    });
    expect(getCheckoutRefDerivedState).not.toHaveBeenCalled();

    first.unsubscribe();
    second.unsubscribe();
    service.dispose();
  });

  test("a failed narrow remote-ref refresh falls back for that workspace", async () => {
    const releaseFetch = createDeferred<void>();
    const getCheckoutShortstat = vi
      .fn()
      .mockResolvedValueOnce({ additions: 1, deletions: 0 })
      .mockResolvedValue({ additions: 2, deletions: 0 });
    const getCheckoutSnapshotFacts = vi.fn(async (cwd: string) => ({
      ...createCheckoutSnapshotFacts(cwd),
      gitCommonDir: join(REPO_CWD, ".git"),
      absoluteGitDir: join(REPO_CWD, ".git"),
    }));
    const getCheckoutRefDerivedState = vi.fn(async () => {
      throw new Error("ref moved again");
    });
    const service = createService({
      getCheckoutSnapshotFacts,
      getCheckoutRefDerivedState,
      getCheckoutShortstat,
      resolveAbsoluteGitDir: vi.fn(async () => join(REPO_CWD, ".git")),
      hasOriginRemote: vi.fn(async () => true),
      runGitFetch: vi.fn(async () => {
        await releaseFetch.promise;
        return {
          changes: [{ kind: "moved" as const, ref: "origin/main", beforeOid: "a", afterOid: "b" }],
          error: null,
        };
      }),
    });
    const listener = vi.fn();
    const subscription = service.registerWorkspace({ cwd: REPO_CWD }, listener);
    await vi.waitFor(() => {
      expect(getCheckoutSnapshotFacts).toHaveBeenCalledTimes(1);
    });

    releaseFetch.resolve();
    await flushPromises();
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => {
      expect(getCheckoutRefDerivedState).toHaveBeenCalledTimes(1);
      expect(getCheckoutSnapshotFacts).toHaveBeenCalledTimes(2);
      expect(getCheckoutShortstat).toHaveBeenCalledTimes(2);
    });
    expect(listener.mock.lastCall?.[0].git.diffStat).toEqual({ additions: 2, deletions: 0 });

    subscription.unsubscribe();
    service.dispose();
  });

  test("explicit forced snapshot refresh recomputes github state and notifies listeners", async () => {
    const getPullRequestStatus = vi
      .fn<() => Promise<PullRequestStatusResult>>()
      .mockResolvedValueOnce(
        createPullRequestStatusResult({
          status: {
            url: "https://github.com/acme/repo/pull/123",
            title: "Before refresh",
            state: "open",
            baseRefName: "main",
            headRefName: "feature",
            isMerged: false,
          },
        }),
      )
      .mockResolvedValueOnce(
        createPullRequestStatusResult({
          status: {
            url: "https://github.com/acme/repo/pull/123",
            title: "After refresh",
            state: "merged",
            baseRefName: "main",
            headRefName: "feature",
            isMerged: true,
          },
        }),
      );

    const nowValues = [new Date("2026-04-12T00:00:00.000Z"), new Date("2026-04-12T00:05:00.000Z")];
    const service = createService({
      getPullRequestStatus,
      now: () => nowValues.shift() ?? new Date("2026-04-12T00:05:00.000Z"),
    });

    const listener = vi.fn();
    const initialSnapshot = await service.getSnapshot(REPO_CWD);
    const subscription = service.registerWorkspace({ cwd: REPO_CWD }, listener);

    expect(initialSnapshot.forge.pullRequest?.title).toBe("Before refresh");

    await service.getSnapshot(REPO_CWD, {
      force: true,
      reason: "test-force-github-refresh",
    });
    await flushPromises();

    expect(getPullRequestStatus).toHaveBeenCalledTimes(2);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(
      createSnapshot(REPO_CWD, {
        forge: {
          pullRequest: {
            url: "https://github.com/acme/repo/pull/123",
            title: "After refresh",
            state: "merged",
            baseRefName: "main",
            headRefName: "feature",
            isMerged: true,
          },
        },
      }),
    );

    subscription.unsubscribe();
    service.dispose();
  });

  test("unchanged runtime snapshots do not emit duplicate updates", async () => {
    const getCheckoutStatus = vi
      .fn<() => Promise<CheckoutStatusGit>>()
      .mockResolvedValueOnce(createCheckoutStatus(REPO_CWD, { remoteUrl: null }))
      .mockResolvedValueOnce(
        createCheckoutStatus(REPO_CWD, {
          currentBranch: "feature/runtime-payloads",
          remoteUrl: null,
          aheadBehind: { ahead: 2, behind: 0 },
          aheadOfOrigin: 2,
        }),
      )
      .mockResolvedValueOnce(
        createCheckoutStatus(REPO_CWD, {
          currentBranch: "feature/runtime-payloads",
          remoteUrl: null,
          aheadBehind: { ahead: 2, behind: 0 },
          aheadOfOrigin: 2,
        }),
      );
    const getPullRequestStatus = vi.fn<() => Promise<PullRequestStatusResult>>().mockResolvedValue(
      createPullRequestStatusResult({
        status: {
          url: "https://github.com/acme/repo/pull/123",
          title: "Runtime payloads",
          state: "open",
          baseRefName: "main",
          headRefName: "feature/runtime-payloads",
          isMerged: false,
        },
      }),
    );

    let nowMs = Date.parse("2026-04-12T00:00:00.000Z");
    const service = createService({
      getCheckoutStatus,
      getPullRequestStatus,
      now: () => new Date(nowMs),
    });

    const listener = vi.fn();
    const initialSnapshot = await service.getSnapshot(REPO_CWD);
    const subscription = service.registerWorkspace({ cwd: REPO_CWD }, listener);

    expect(initialSnapshot.git.currentBranch).toBe("main");

    nowMs += 3_000;
    await service.refresh(REPO_CWD);
    await flushPromises();

    nowMs += 3_000;
    await service.refresh(REPO_CWD);
    await flushPromises();

    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(
      createSnapshot(REPO_CWD, {
        git: {
          currentBranch: "feature/runtime-payloads",
          remoteUrl: null,
          aheadBehind: { ahead: 2, behind: 0 },
          aheadOfOrigin: 2,
        },
        forge: {
          featuresEnabled: false,
          pullRequest: null,
        },
      }),
    );

    subscription.unsubscribe();
    service.dispose();
  });

  test("forced snapshot refresh emits even when the fingerprint matches", async () => {
    const getCheckoutStatus = vi.fn(async () => createCheckoutStatus(REPO_CWD));
    const getPullRequestStatus = vi.fn(async () => createPullRequestStatusResult());
    let nowMs = Date.parse("2026-04-12T00:00:00.000Z");
    const service = createService({
      getCheckoutStatus,
      getPullRequestStatus,
      now: () => new Date(nowMs),
    });

    const listener = vi.fn();
    await service.getSnapshot(REPO_CWD);
    const subscription = service.registerWorkspace({ cwd: REPO_CWD }, listener);

    await service.getSnapshot(REPO_CWD, {
      force: true,
      reason: "test-force-emit",
    });
    await flushPromises();

    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(createSnapshot(REPO_CWD));

    subscription.unsubscribe();
    service.dispose();
  });

  test("watches nested repository changes through one recursive checkout subscription", async () => {
    const unsubscribe = vi.fn(async () => {});
    const updateIgnore = vi.fn(async () => {});
    const subscribe = vi.fn(async () => ({
      updateIgnore,
      unsubscribe,
    }));
    const service = createService({ subscribe });

    const subscription = await service.requestWorkingTreeWatch(
      path.join(REPO_CWD, "packages", "server"),
      vi.fn(),
    );

    expect(subscription.repoRoot).toBe(REPO_CWD);
    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(subscribe).toHaveBeenCalledWith(REPO_CWD, expect.any(Function), {
      ignore: [join(REPO_CWD, ".git")],
      signal: expect.any(AbortSignal),
    });

    subscription.unsubscribe();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    service.dispose();
  });

  test("requestWorkingTreeWatch reference-counts watchers by cwd", async () => {
    const unsubscribe = vi.fn(async () => {});
    const updateIgnore = vi.fn(async () => {});
    const subscribe = vi.fn(async () => ({
      updateIgnore,
      unsubscribe,
    }));
    const service = createService({ subscribe });

    const firstListener = vi.fn();
    const secondListener = vi.fn();
    const first = await service.requestWorkingTreeWatch(REPO_CWD, firstListener);
    const second = await service.requestWorkingTreeWatch(join(REPO_CWD, "."), secondListener);

    expect(first.repoRoot).toBe(REPO_CWD);
    expect(second.repoRoot).toBe(REPO_CWD);
    expect(subscribe).toHaveBeenCalledTimes(1);

    first.unsubscribe();
    expect(unsubscribe).not.toHaveBeenCalled();

    second.unsubscribe();
    expect(unsubscribe).toHaveBeenCalledTimes(1);

    service.dispose();
  });

  test.each(["repository metadata", "working tree"])(
    "recovers after a %s watcher subscription times out during setup",
    async (kind) => {
      const watchPath = kind === "repository metadata" ? join(REPO_CWD, ".git") : REPO_CWD;
      let attempts = 0;
      const subscribe = vi.fn(async (directory: string) => {
        if (directory === watchPath && ++attempts === 1) {
          return new Promise<ReturnType<typeof createAsyncSubscription>>(() => {});
        }
        return createAsyncSubscription();
      });
      const getCheckoutStatus = vi.fn(async (cwd: string) => createCheckoutStatus(cwd));
      const service = createService({ subscribe, getCheckoutStatus });
      const subscription = service.registerWorkspace({ cwd: REPO_CWD }, vi.fn());
      try {
        await settle(() => expect(attempts).toBe(1));
        await vi.advanceTimersByTimeAsync(WORKSPACE_GIT_WATCHER_SUBSCRIBE_TIMEOUT_MS);
        await waitForObservationToSettle(service, 1);
        const readsBeforePoll = getCheckoutStatus.mock.calls.length;
        await vi.advanceTimersByTimeAsync(5_000);
        await waitForRefreshesToSettle(service);
        expect(getCheckoutStatus.mock.calls.length).toBeGreaterThan(readsBeforePoll);
        await vi.advanceTimersByTimeAsync(24_999);
        expect(attempts).toBe(1);
        await vi.advanceTimersByTimeAsync(1);
        await settle(() => expect(attempts).toBe(2));
        // Recovery emits a debounced working-tree refresh before observation takes over.
        await vi.advanceTimersByTimeAsync(1_000);
        await waitForRefreshesToSettle(service);
        const readsAfterRecovery = getCheckoutStatus.mock.calls.length;
        await vi.advanceTimersByTimeAsync(20_000);
        await waitForRefreshesToSettle(service);
        expect(getCheckoutStatus.mock.calls.length).toBe(readsAfterRecovery);
      } finally {
        subscription.unsubscribe();
        await service.dispose();
      }
    },
    15_000,
  );

  test.each(["repository metadata", "working tree"])(
    "aborts each timed-out %s watcher setup and backs retries off toward an hour",
    async (kind) => {
      const watchPath = kind === "repository metadata" ? join(REPO_CWD, ".git") : REPO_CWD;
      const setup = createStallingWatchSetup(watchPath);
      const getCheckoutStatus = vi.fn(async (cwd: string) => createCheckoutStatus(cwd));
      const service = createService({ subscribe: setup.subscribe, getCheckoutStatus });
      const subscription = service.registerWorkspace({ cwd: REPO_CWD }, vi.fn());
      try {
        await settle(() => expect(setup.signals).toHaveLength(1));
        await setup.expectAttemptAbortedAtDeadline();
        await waitForObservationToSettle(service, 1);
        for (const delayMs of [
          30_000, 60_000, 120_000, 240_000, 480_000, 960_000, 1_920_000, 3_600_000,
        ]) {
          await setup.expectNextAttemptAfter(delayMs, service);
          await setup.expectAttemptAbortedAtDeadline();
        }
        // Degraded polling keeps the checkout fresh while the watcher waits out an hour.
        const readsBeforeCappedWait = getCheckoutStatus.mock.calls.length;
        await setup.expectNextAttemptAfter(3_600_000, service);
        expect(getCheckoutStatus.mock.calls.length).toBeGreaterThanOrEqual(
          readsBeforeCappedWait + 59,
        );
      } finally {
        subscription.unsubscribe();
        await service.dispose();
      }
    },
    30_000,
  );

  test("rejects and unsubscribes a watcher subscription that resolves past its deadline before the timeout timer runs", async () => {
    vi.useFakeTimers();
    let monotonicMs = 1_000;
    const lateSubscription = createAsyncSubscription();
    let attempts = 0;
    const subscribe = vi.fn(async (directory: string) => {
      if (directory === REPO_CWD && ++attempts === 1) {
        // Advance the monotonic clock past the deadline without firing timers, matching a
        // synchronous stall whose subscribe() resolves in a microtask before setTimeout runs.
        monotonicMs += WORKSPACE_GIT_WATCHER_SUBSCRIBE_TIMEOUT_MS + 500;
        return lateSubscription;
      }
      return createAsyncSubscription();
    });
    const service = createService({ subscribe, monotonicNow: () => monotonicMs });
    const subscription = service.registerWorkspace({ cwd: REPO_CWD }, vi.fn());
    try {
      await settle(() => expect(attempts).toBe(1));
      await waitForObservationToSettle(service, 1);
      expect(lateSubscription.unsubscribe).toHaveBeenCalledTimes(1);
      // Confirm timeout backoff was recorded (first retry waits 30s).
      await vi.advanceTimersByTimeAsync(29_999);
      expect(attempts).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      await settle(() => expect(attempts).toBe(2));
    } finally {
      subscription.unsubscribe();
      await service.dispose();
    }
  });

  test.each(["repository metadata", "working tree"])(
    "keeps the %s watcher retry delay when the last observer reconnects",
    async (kind) => {
      const watchPath = kind === "repository metadata" ? join(REPO_CWD, ".git") : REPO_CWD;
      const setup = createStallingWatchSetup(watchPath);
      const service = createService({ subscribe: setup.subscribe, now: () => new Date() });
      const first = service.registerWorkspace({ cwd: REPO_CWD }, () => {});
      try {
        await settle(() => expect(setup.signals).toHaveLength(1));
        await setup.expectAttemptAbortedAtDeadline();
        await waitForObservationToSettle(service, 1);
        await setup.expectNextAttemptAfter(30_000, service);
        await setup.expectAttemptAbortedAtDeadline();
        first.unsubscribe();

        await vi.advanceTimersByTimeAsync(15_000);
        const second = service.registerWorkspace({ cwd: REPO_CWD }, () => {});
        try {
          await settle(() => {
            const metrics = service.getMetrics();
            const observationReady =
              metrics.repositoryWorkspaceLinkCount === 1 &&
              metrics.workspaceObservationSetupInFlightCount === 0;
            expect(observationReady || setup.signals.length > 2).toBe(true);
          });
          expect(setup.signals).toHaveLength(2);
          await setup.expectNextAttemptAfter(45_000, service);
          await setup.expectAttemptAbortedAtDeadline();
          await setup.expectNextAttemptAfter(120_000, service);
        } finally {
          second.unsubscribe();
        }
      } finally {
        await service.dispose();
      }
    },
  );

  test.each(["repository metadata", "working tree"])(
    "keeps the scheduled %s watcher retry after an error and a setup timeout",
    async (kind) => {
      const watchPath = kind === "repository metadata" ? join(REPO_CWD, ".git") : REPO_CWD;
      const setup = createStallingWatchSetup(watchPath);
      setup.acceptNextAttempt();
      const service = createService({ subscribe: setup.subscribe, now: () => new Date() });
      const first = service.registerWorkspace({ cwd: REPO_CWD }, () => {});
      try {
        await waitForObservationToSettle(service, 1);
        expect(setup.signals).toHaveLength(1);
        setup.failAcceptedWatcher();
        await setup.expectNextAttemptAfter(30_000, service);
        await setup.expectAttemptAbortedAtDeadline();
        first.unsubscribe();

        await vi.advanceTimersByTimeAsync(15_000);
        const second = service.registerWorkspace({ cwd: REPO_CWD }, () => {});
        try {
          await waitForObservationToSettle(service, 1);
          await setup.expectNextAttemptAfter(45_000, service);
        } finally {
          second.unsubscribe();
        }
      } finally {
        await service.dispose();
      }
    },
  );

  test.each(["repository metadata", "working tree"])(
    "an accepted %s watcher subscription resets the setup-timeout backoff",
    async (kind) => {
      const watchPath = kind === "repository metadata" ? join(REPO_CWD, ".git") : REPO_CWD;
      const setup = createStallingWatchSetup(watchPath);
      const service = createService({ subscribe: setup.subscribe });
      const subscription = service.registerWorkspace({ cwd: REPO_CWD }, vi.fn());
      try {
        await settle(() => expect(setup.signals).toHaveLength(1));
        await setup.expectAttemptAbortedAtDeadline();
        for (const delayMs of [30_000, 60_000, 120_000, 240_000, 480_000]) {
          await setup.expectNextAttemptAfter(delayMs, service);
          await setup.expectAttemptAbortedAtDeadline();
        }
        setup.acceptNextAttempt();
        await setup.expectNextAttemptAfter(960_000, service);
        setup.failAcceptedWatcher();
        // The ordinary recovery ladder's ceiling applies again, not the 32-minute timeout step.
        await setup.expectNextAttemptAfter(300_000, service);
        await setup.expectAttemptAbortedAtDeadline();
        await setup.expectNextAttemptAfter(300_000, service);
      } finally {
        subscription.unsubscribe();
        await service.dispose();
      }
    },
    30_000,
  );

  test.each(["repository metadata", "working tree"])(
    "ignores expired %s watcher callbacks after recovery",
    async (kind) => {
      const watchPath = kind === "repository metadata" ? join(REPO_CWD, ".git") : REPO_CWD;
      let attempts = 0;
      const callbacks: Array<
        (error: Error | null, events: Array<{ path: string; type: "update" }>) => void
      > = [];
      const recovered = createAsyncSubscription();
      const subscribe = vi.fn(async (directory: string, callback: (typeof callbacks)[number]) => {
        if (directory === watchPath) callbacks.push(callback);
        if (directory === watchPath && ++attempts === 1) {
          return new Promise<ReturnType<typeof createAsyncSubscription>>(() => {});
        }
        return directory === watchPath ? recovered : createAsyncSubscription();
      });
      const getCheckoutStatus = vi.fn(async (cwd: string) => createCheckoutStatus(cwd));
      const service = createService({ subscribe, getCheckoutStatus });
      const subscription = service.registerWorkspace({ cwd: REPO_CWD }, vi.fn());
      try {
        await settle(() => expect(attempts).toBe(1));
        await vi.advanceTimersByTimeAsync(WORKSPACE_GIT_WATCHER_SUBSCRIBE_TIMEOUT_MS);
        await waitForObservationToSettle(service, 1);
        const readsBeforePoll = getCheckoutStatus.mock.calls.length;
        await vi.advanceTimersByTimeAsync(5_000);
        await waitForRefreshesToSettle(service);
        expect(getCheckoutStatus.mock.calls.length).toBeGreaterThan(readsBeforePoll);
        await vi.advanceTimersByTimeAsync(24_999);
        expect(attempts).toBe(1);
        await vi.advanceTimersByTimeAsync(1);
        await settle(() => expect(attempts).toBe(2));
        // Recovery emits a debounced working-tree refresh before observation takes over.
        await vi.advanceTimersByTimeAsync(1_000);
        await waitForRefreshesToSettle(service);
        const readsAfterRecovery = getCheckoutStatus.mock.calls.length;
        callbacks[0]!(new Error("expired watcher stopped"), []);
        callbacks[0]!(null, [{ path: join(watchPath, "stale.ts"), type: "update" }]);
        expect(recovered.unsubscribe).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(20_000);
        await waitForRefreshesToSettle(service);
        expect(getCheckoutStatus.mock.calls.length).toBe(readsAfterRecovery);
        expect(recovered.unsubscribe).not.toHaveBeenCalled();
      } finally {
        subscription.unsubscribe();
        await service.dispose();
      }
    },
    15_000,
  );

  test.each(["repository metadata", "working tree"])(
    "refreshes changes missed before %s watcher recovery",
    async (kind) => {
      const watchPath = kind === "repository metadata" ? join(REPO_CWD, ".git") : REPO_CWD;
      let attempts = 0;
      let changed = false;
      const subscribe = vi.fn(async (directory: string) => {
        if (directory === watchPath && ++attempts === 1) {
          return new Promise<ReturnType<typeof createAsyncSubscription>>(() => {});
        }
        return createAsyncSubscription();
      });
      const getCheckoutStatus = vi.fn(async (cwd: string) =>
        createCheckoutStatus(cwd, {
          isDirty: changed,
          currentBranch: changed ? "feature" : "main",
        }),
      );
      const service = createService({
        subscribe,
        getCheckoutStatus,
        getCheckoutSnapshotFacts: async (cwd) => ({
          ...createCheckoutSnapshotFacts(cwd),
          currentBranch: changed ? "feature" : "main",
        }),
      });
      const snapshots: WorkspaceGitRuntimeSnapshot[] = [];
      service.onSnapshotUpdated((snapshot) => snapshots.push(snapshot));
      const subscription = service.registerWorkspace({ cwd: REPO_CWD }, vi.fn());
      try {
        await settle(() => expect(attempts).toBe(1));
        await vi.advanceTimersByTimeAsync(WORKSPACE_GIT_WATCHER_SUBSCRIBE_TIMEOUT_MS);
        await waitForObservationToSettle(service, 1);
        await vi.advanceTimersByTimeAsync(29_999);
        await waitForRefreshesToSettle(service);
        expect(snapshots.at(-1)?.git).toMatchObject({ currentBranch: "main", isDirty: false });
        changed = true;
        await vi.advanceTimersByTimeAsync(1);
        await settle(() => expect(attempts).toBe(2));
        await vi.advanceTimersByTimeAsync(1_000);
        await waitForRefreshesToSettle(service);
        expect(snapshots.at(-1)?.git).toMatchObject(
          kind === "repository metadata" ? { currentBranch: "feature" } : { isDirty: true },
        );
        const readsAfterRecovery = getCheckoutStatus.mock.calls.length;
        await vi.advanceTimersByTimeAsync(20_000);
        await waitForRefreshesToSettle(service);
        expect(getCheckoutStatus.mock.calls.length).toBe(readsAfterRecovery);
      } finally {
        subscription.unsubscribe();
        await service.dispose();
      }
    },
  );

  test.each(["repository metadata", "working tree"])(
    "settles a pending %s watcher retry after the final consumer leaves",
    async (kind) => {
      const watchPath = kind === "repository metadata" ? join(REPO_CWD, ".git") : REPO_CWD;
      let attempts = 0;
      const subscribe = vi.fn(async (directory: string) => {
        if (directory === watchPath) {
          attempts += 1;
          return new Promise<ReturnType<typeof createAsyncSubscription>>(() => {});
        }
        return createAsyncSubscription();
      });
      const getCheckoutStatus = vi.fn(async (cwd: string) => createCheckoutStatus(cwd));
      const service = createService({ subscribe, getCheckoutStatus });
      const subscription = service.registerWorkspace({ cwd: REPO_CWD }, vi.fn());
      try {
        await settle(() => expect(attempts).toBe(1));
        await vi.advanceTimersByTimeAsync(WORKSPACE_GIT_WATCHER_SUBSCRIBE_TIMEOUT_MS);
        await waitForObservationToSettle(service, 1);
        await vi.advanceTimersByTimeAsync(30_000);
        await settle(() => expect(attempts).toBe(2));
        subscription.unsubscribe();
        await waitForRefreshesToSettle(service);
        const readsAfterUnsubscribe = getCheckoutStatus.mock.calls.length;
        // Vitest reports any unhandled rejection as a suite failure.
        await vi.advanceTimersByTimeAsync(WORKSPACE_GIT_WATCHER_SUBSCRIBE_TIMEOUT_MS);
        await vi.advanceTimersByTimeAsync(300_000);
        expect(attempts).toBe(2);
        expect(vi.getTimerCount()).toBe(0);
        expect(getCheckoutStatus.mock.calls.length).toBe(readsAfterUnsubscribe);
      } finally {
        subscription.unsubscribe();
        await service.dispose();
      }
    },
  );

  test("metadata recovery reconciles exclusions changed during the outage", async () => {
    let ignoredDirectories = "generated/\n";
    let attempts = 0;
    let workingTreeCallback!: (
      error: Error | null,
      events: Array<{ path: string; type: "delete" }>,
    ) => void;
    const workingTreeSubscription = createAsyncSubscription();
    const subscribe = vi.fn(async (directory: string, callback: typeof workingTreeCallback) => {
      if (directory === join(REPO_CWD, ".git") && ++attempts === 1) {
        return new Promise<ReturnType<typeof createAsyncSubscription>>(() => {});
      }
      if (directory === REPO_CWD) {
        workingTreeCallback = callback;
        return workingTreeSubscription;
      }
      return createAsyncSubscription();
    });
    const runGitCommand = vi.fn(async (args: string[]) => ({
      stdout: args[0] === "rev-parse" ? `${REPO_CWD}\n` : ignoredDirectories,
      stderr: "",
      truncated: false,
      exitCode: 0,
      signal: null,
    }));
    const getCheckoutStatus = vi.fn(async (cwd: string) => createCheckoutStatus(cwd));
    const service = createService({ subscribe, runGitCommand, getCheckoutStatus });
    const subscription = service.registerWorkspace({ cwd: REPO_CWD }, vi.fn());
    try {
      await settle(() => expect(attempts).toBe(1));
      await vi.advanceTimersByTimeAsync(WORKSPACE_GIT_WATCHER_SUBSCRIBE_TIMEOUT_MS);
      await waitForObservationToSettle(service, 1);
      expect(subscribe.mock.calls.find(([directory]) => directory === REPO_CWD)).toBeDefined();
      ignoredDirectories = ""; // info/exclude changed while metadata observation was unavailable.
      await vi.advanceTimersByTimeAsync(30_000);
      await settle(() => expect(attempts).toBe(2));
      await vi.advanceTimersByTimeAsync(1_000);
      await waitForRefreshesToSettle(service);
      const readsAfterRecovery = getCheckoutStatus.mock.calls.length;
      workingTreeCallback(null, [
        { path: join(REPO_CWD, "generated", "output.ts"), type: "delete" },
      ]);
      await vi.advanceTimersByTimeAsync(1_000);
      await waitForRefreshesToSettle(service);
      expect(getCheckoutStatus.mock.calls.length).toBeGreaterThan(readsAfterRecovery);
      expect(workingTreeSubscription.updateIgnore).toHaveBeenCalledWith([join(REPO_CWD, ".git")]);
    } finally {
      subscription.unsubscribe();
      await service.dispose();
    }
  });

  test("sets a bounded polling fallback when recursive observation is unavailable", async () => {
    const subscribe = vi.fn(async () => {
      throw new Error("watcher unavailable");
    });
    const service = createService({ subscribe });
    const subscription = await service.requestWorkingTreeWatch(REPO_CWD, vi.fn());

    expect(vi.getTimerCount()).toBe(2);

    subscription.unsubscribe();
    service.dispose();
  });

  test("non-git directories fall back to watching cwd with polling", async () => {
    const subscribe = vi.fn(async () => createAsyncSubscription());
    const runGitCommand = vi.fn(async () => {
      throw new Error("not a git repository");
    });
    const resolveAbsoluteGitDir = vi.fn(async () => null);
    const service = createService({
      subscribe,
      runGitCommand,
      resolveAbsoluteGitDir,
    });

    const plainCwd = path.join(os.tmpdir(), "plain");
    const subscription = await service.requestWorkingTreeWatch(plainCwd, vi.fn());

    expect(subscription.repoRoot).toBeNull();
    expect(subscribe).toHaveBeenCalledWith(plainCwd, expect.any(Function), {
      ignore: [join(plainCwd, ".git")],
      signal: expect.any(AbortSignal),
    });
    expect(vi.getTimerCount()).toBe(1);

    subscription.unsubscribe();
    service.dispose();
  });

  test("working tree changes notify watch listeners immediately", async () => {
    const watchCallbacks: Array<
      (error: Error | null, events: Array<{ path: string; type: "update" }>) => void
    > = [];
    const subscribe = vi.fn(async (_path: string, callback: (typeof watchCallbacks)[number]) => {
      watchCallbacks.push(callback);
      return createAsyncSubscription();
    });
    const service = createService({ subscribe });
    const listener = vi.fn();

    const subscription = await service.requestWorkingTreeWatch(REPO_CWD, listener);
    expect(watchCallbacks).toHaveLength(1);

    watchCallbacks[0]?.(null, [{ path: join(REPO_CWD, "file.ts"), type: "update" }]);

    expect(listener).toHaveBeenCalledTimes(1);

    subscription.unsubscribe();
    service.dispose();
  });

  test("working tree changes force a fresh diff stat for workspace subscribers", async () => {
    const watchCallbacks: Array<{
      path: string;
      callback: (error: Error | null, events: Array<{ path: string; type: "update" }>) => void;
    }> = [];
    const subscribe = vi.fn(
      async (watchPath: string, callback: (typeof watchCallbacks)[number]["callback"]) => {
        watchCallbacks.push({ path: watchPath, callback });
        return createAsyncSubscription();
      },
    );
    const getCheckoutWorktreeState = vi.fn(async () => ({
      isDirty: true,
      diffStat: { additions: 8, deletions: 3 },
    }));
    const backgroundFetch = createDeferred<void>();
    const service = createService({
      getCheckoutWorktreeState,
      runGitFetch: vi.fn(async () => {
        await backgroundFetch.promise;
        return { changes: [], error: null };
      }),
      subscribe,
    });
    const workspaceListener = vi.fn();

    const initialSnapshot = await service.getSnapshot(REPO_CWD);
    const workspaceSubscription = service.registerWorkspace({ cwd: REPO_CWD }, workspaceListener);
    const diffSubscription = await service.requestWorkingTreeWatch(REPO_CWD, vi.fn());
    await vi.waitFor(() => {
      expect(service.getMetrics().repositoryWorkspaceLinkCount).toBe(1);
    });

    expect(initialSnapshot.git.diffStat).toEqual({ additions: 1, deletions: 0 });
    const repoRootWatch = watchCallbacks.find((entry) => entry.path === REPO_CWD);
    expect(repoRootWatch).toBeDefined();

    repoRootWatch?.callback(null, [{ path: join(REPO_CWD, "file.ts"), type: "update" }]);
    await vi.advanceTimersByTimeAsync(1_000);
    await flushPromises();

    expect(getCheckoutWorktreeState).toHaveBeenCalledWith(
      REPO_CWD,
      expect.objectContaining({ paseoHome: "/tmp/paseo-test" }),
    );
    expect(workspaceListener).toHaveBeenCalledWith(
      createSnapshot(REPO_CWD, {
        git: { isDirty: true, diffStat: { additions: 8, deletions: 3 } },
      }),
    );

    diffSubscription.unsubscribe();
    workspaceSubscription.unsubscribe();
    service.dispose();
  });

  test("checkoutDiffCache evicts least-recently-used entries past its size cap", async () => {
    vi.useRealTimers();
    const getCheckoutDiff = vi.fn(async (cwd: string) => ({
      diff: `diff for ${cwd}`,
    }));
    const service = createService({
      getCheckoutDiff: getCheckoutDiff as unknown as ReturnType<typeof vi.fn>,
    });

    const CACHE_MAX = 64;
    const OVERFLOW = 5;

    for (let i = 0; i < CACHE_MAX + OVERFLOW; i++) {
      await service.getCheckoutDiff(`/tmp/repo-${i}`, { mode: "uncommitted" });
    }
    expect(getCheckoutDiff).toHaveBeenCalledTimes(CACHE_MAX + OVERFLOW);

    await service.getCheckoutDiff(`/tmp/repo-${CACHE_MAX - 1}`, { mode: "uncommitted" });
    expect(getCheckoutDiff).toHaveBeenCalledTimes(CACHE_MAX + OVERFLOW);

    await service.getCheckoutDiff("/tmp/repo-0", { mode: "uncommitted" });
    expect(getCheckoutDiff).toHaveBeenCalledTimes(CACHE_MAX + OVERFLOW + 1);

    service.dispose();
  });
});

describe("external state change bursts", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test("reads the forge immediately, then at most once per cooldown per workspace", async () => {
    const getPullRequestStatus = vi.fn(async () => createPullRequestStatusResult());
    const service = createService({ getPullRequestStatus });
    const cwds = Array.from({ length: 20 }, (_, index) => `${REPO_CWD}-burst-${index}`);
    for (const cwd of cwds) {
      service.registerWorkspace({ cwd }, vi.fn());
    }
    await vi.advanceTimersByTimeAsync(5_000);
    await waitForRefreshesToSettle(service);
    getPullRequestStatus.mockClear();

    for (const cwd of cwds) service.onWorkspaceStateMayHaveChanged(cwd);
    await vi.advanceTimersByTimeAsync(1_000);
    await waitForRefreshesToSettle(service);
    expect(getPullRequestStatus).toHaveBeenCalledTimes(20);

    // One agent shell call per workspace every 5 seconds for the rest of the minute.
    for (let step = 0; step < 11; step += 1) {
      await vi.advanceTimersByTimeAsync(4_000);
      for (const cwd of cwds) service.onWorkspaceStateMayHaveChanged(cwd);
      await vi.advanceTimersByTimeAsync(1_000);
      await waitForRefreshesToSettle(service);
    }
    // 240 reports: one leading read per workspace plus one at the end of the first window.
    expect(getPullRequestStatus).toHaveBeenCalledTimes(40);

    // Reports merged inside a window are still read when it ends, and dispose drops the timers.
    await vi.advanceTimersByTimeAsync(10_000);
    await waitForRefreshesToSettle(service);
    const afterWindow = getPullRequestStatus.mock.calls.length;
    expect(afterWindow).toBeGreaterThan(40);
    service.dispose();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(getPullRequestStatus).toHaveBeenCalledTimes(afterWindow);
  });
});

describe("fewer automatic git and gh reads", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test("never reads the forge unasked when automatic PR checks are off", async () => {
    const getPullRequestStatus = vi.fn(async () => createPullRequestStatusResult());
    const service = createService({ getPullRequestStatus }, { forgeAutoRefresh: false });
    service.registerWorkspace({ cwd: REPO_CWD }, vi.fn());
    await vi.advanceTimersByTimeAsync(5_000);
    await waitForRefreshesToSettle(service);
    service.onWorkspaceStateMayHaveChanged(REPO_CWD);
    await service.getSnapshot(REPO_CWD, { force: true, reason: "open_project" });
    await vi.advanceTimersByTimeAsync(600_000);
    await waitForRefreshesToSettle(service);
    expect(getPullRequestStatus).not.toHaveBeenCalled();

    await service.getSnapshot(REPO_CWD, { force: true, reason: "manual-refresh" });
    expect(getPullRequestStatus).toHaveBeenCalledTimes(1);
    service.dispose();
  });

  test("holds refreshes of an idle folder until it is opened or an agent runs in it", async () => {
    const running: string[] = [];
    const getCheckoutStatus = vi.fn(async (cwd: string) => createCheckoutStatus(cwd));
    const service = createService(
      { getCheckoutStatus, now: () => new Date(Date.now()) },
      { forgeAutoRefresh: false, listRunningAgentCwds: () => running },
    );
    service.registerWorkspace({ cwd: REPO_CWD }, vi.fn());
    await vi.advanceTimersByTimeAsync(5_000);
    await waitForRefreshesToSettle(service);
    getCheckoutStatus.mockClear();

    service.scheduleRefreshForCwd(REPO_CWD);
    await vi.advanceTimersByTimeAsync(5_000);
    await waitForRefreshesToSettle(service);
    expect(getCheckoutStatus).not.toHaveBeenCalled();

    service.markWorkspaceOpened(REPO_CWD);
    await settle(() => expect(getCheckoutStatus.mock.calls.length).toBeGreaterThan(0));
    await waitForRefreshesToSettle(service);

    await vi.advanceTimersByTimeAsync(11 * 60_000);
    await waitForRefreshesToSettle(service);
    getCheckoutStatus.mockClear();
    running.push(REPO_CWD);
    service.scheduleRefreshForCwd(REPO_CWD);
    await vi.advanceTimersByTimeAsync(5_000);
    await settle(() => expect(getCheckoutStatus.mock.calls.length).toBeGreaterThan(0));
    await waitForRefreshesToSettle(service);

    // A path inside the folder counts as opening it.
    running.length = 0;
    getCheckoutStatus.mockClear();
    service.scheduleRefreshForCwd(REPO_CWD);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(getCheckoutStatus).not.toHaveBeenCalled();
    service.markWorkspaceOpened(`${REPO_CWD}/packages/app`);
    await settle(() => expect(getCheckoutStatus.mock.calls.length).toBeGreaterThan(0));
    service.dispose();
  });
  test("slow refresh stage timings stay with their own target under concurrency", async () => {
    vi.useRealTimers();
    const warns: Array<Record<string, unknown>> = [];
    const logger = {
      child: () => logger,
      debug: vi.fn(),
      warn: vi.fn((obj: Record<string, unknown>) => {
        warns.push(obj);
      }),
    };
    const slowCwd = path.resolve("/tmp/stage-slow");
    const fastCwd = path.resolve("/tmp/stage-fast");
    const getCheckoutStatus = vi.fn(async (cwd: string) => {
      await delay(cwd === slowCwd ? 800 : 20);
      return createCheckoutStatus(cwd);
    });
    const service = new WorkspaceGitServiceImpl({
      logger: logger as unknown as pino.Logger,
      paseoHome: "/tmp/paseo-test",
      deps: {
        ...buildDefaultTestServiceDeps(),
        getCheckoutStatus,
        // 閾値を0にして、遅い側も速い側も必ず記録を出す(従来は10秒未満で出なかった)。
        slowRefreshThresholdMs: 0,
      },
    });
    try {
      // 制限器4本を20ミリ秒ずつ占有する3件を先に流し、続く2件の waited を押し上げる。
      const blockers = ["/tmp/block-1", "/tmp/block-2", "/tmp/block-3"].map((cwd) =>
        service.getSnapshot(cwd, { includeForge: false }),
      );
      const slow = service.refresh(slowCwd);
      const fast = service.refresh(fastCwd);
      await Promise.all([...blockers, slow, fast]);
    } finally {
      service.dispose();
    }
    const byCwd = new Map<string, Record<string, unknown>>();
    for (const w of warns) {
      if (typeof w.cwd === "string" && (w.cwd === slowCwd || w.cwd === fastCwd)) {
        byCwd.set(w.cwd, w);
      }
    }
    const slowWarn = byCwd.get(slowCwd);
    const fastWarn = byCwd.get(fastCwd);
    // 無条件で検査する。記録が出なければここで落ちる(欄を消す・共有欄に戻すと落ちる)。
    expect(slowWarn).toBeDefined();
    expect(fastWarn).toBeDefined();
    for (const w of [slowWarn as Record<string, unknown>, fastWarn as Record<string, unknown>]) {
      expect(typeof w.statusMs).toBe("number");
      expect(typeof w.gitWaitedMs).toBe("number");
      expect(typeof w.gitRunMs).toBe("number");
      expect(typeof w.gitMaxWaitedMs).toBe("number");
      expect(typeof w.gitMaxRunMs).toBe("number");
      expect(typeof w.gitCommands).toBe("number");
      // この経路では測っていない段は null(0ではない)。
      expect(w.worktreeMs).toBeNull();
      expect(w.refDerivedMs).toBeNull();
      expect(w.forgeMs).toBeNull();
    }
    // 共有欄なら速い側の statusMs が遅い側に寄る。各回別の入れ物なら差が残る。
    expect(slowWarn?.statusMs as number).toBeGreaterThan(fastWarn?.statusMs as number);
    expect(slowWarn?.statusMs as number).toBeGreaterThan(300);
    expect(fastWarn?.statusMs as number).toBeLessThan(300);
  });
});
