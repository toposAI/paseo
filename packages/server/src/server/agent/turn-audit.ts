import { appendFileSync, renameSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** Who asked for the running turn to be cancelled. Only "stop" is the Stop button. */
export type TurnCancelRequestedBy = "stop" | "reload" | "replace" | "rewind";

/**
 * Append-only record of message dispatch and turn endings, for the periodic (15 minute) health
 * check that catches "a turn was interrupted without anyone pressing Stop". The timeline itself
 * lives in memory only, so without this file nothing outside the daemon can tell an interrupt
 * caused by a message (the bug this exists to catch) from one caused by the Stop button.
 *
 * Record kinds:
 * - `send`: a message was accepted for an agent, with how it was dispatched.
 * - `cancel_request`: a turn cancellation was asked for; `detail` says by whom.
 * - `turn_started` / `turn_completed` / `turn_failed` / `turn_canceled`: the turn's own events.
 *
 * Best effort only: auditing must never break a send or a turn.
 */
export interface TurnAuditRecord {
  kind:
    | "send"
    | "cancel_request"
    | "turn_started"
    | "turn_completed"
    | "turn_failed"
    | "turn_canceled";
  agentId: string;
  /** send: how the message was dispatched. cancel_request/turn_canceled: why. */
  detail?: string;
  provider?: string;
  turnId?: string;
}

const MAX_BYTES = 5 * 1024 * 1024;

export function turnAuditPath(): string {
  const home = process.env.PASEO_HOME || join(homedir(), ".paseo");
  return join(home, "turn_audit.jsonl");
}

export function appendTurnAudit(record: TurnAuditRecord): void {
  // Test runs would otherwise fill the real audit file with fake agents.
  if (process.env.VITEST) return;
  try {
    const path = turnAuditPath();
    try {
      if (statSync(path).size > MAX_BYTES) {
        renameSync(path, `${path}.1`);
      }
    } catch {
      // No file yet, or it cannot be rotated: appending is still the right next step.
    }
    const line = JSON.stringify({ at: new Date().toISOString(), ...record });
    appendFileSync(path, `${line}\n`);
  } catch {
    // Never let the audit trail break a turn.
  }
}
