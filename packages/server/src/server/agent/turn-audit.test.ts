import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appendTurnAudit, turnAuditPath } from "./turn-audit.js";

/**
 * The hourly Topos check reads this file. If the record shape drifts, that check silently
 * stops noticing interrupted turns, so the shape is pinned here.
 */
describe("turn audit", () => {
  const cleanups: Array<() => void> = [];
  let originalHome: string | undefined;
  let originalVite: string | undefined;

  beforeEach(() => {
    const home = mkdtempSync(join(tmpdir(), "turn-audit-"));
    originalHome = process.env.PASEO_HOME;
    originalVite = process.env.VITEST;
    process.env.PASEO_HOME = home;
    // The writer stays quiet during test runs; this file is the one place that needs it on.
    delete process.env.VITEST;
    cleanups.push(() => {
      if (originalHome === undefined) delete process.env.PASEO_HOME;
      else process.env.PASEO_HOME = originalHome;
      if (originalVite === undefined) delete process.env.VITEST;
      else process.env.VITEST = originalVite;
      rmSync(home, { recursive: true, force: true });
    });
  });

  afterEach(() => {
    while (cleanups.length) cleanups.pop()!();
  });

  it("appends one JSON line per record under PASEO_HOME", () => {
    appendTurnAudit({ kind: "send", agentId: "agent-1", detail: "queued" });
    appendTurnAudit({
      kind: "turn_canceled",
      agentId: "agent-1",
      provider: "claude",
      turnId: "turn-1",
      detail: "interrupted",
    });

    const lines = readFileSync(turnAuditPath(), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ kind: "send", agentId: "agent-1", detail: "queued" });
    expect(lines[1]).toMatchObject({
      kind: "turn_canceled",
      agentId: "agent-1",
      provider: "claude",
      turnId: "turn-1",
      detail: "interrupted",
    });
    expect(typeof lines[0]!.at).toBe("string");
  });

  it("never throws when the file cannot be written", () => {
    process.env.PASEO_HOME = "/dev/null/not-a-directory";
    expect(() => appendTurnAudit({ kind: "send", agentId: "agent-1" })).not.toThrow();
  });
});
