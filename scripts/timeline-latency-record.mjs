// Pairs transcript tool_use/tool_result lines with timeline tool_call events by id.
// Keeps only ids, times and sizes. Output is capped at maxRecords.
const SETTLE_MS = 5_000;

export function createProbeRecorder({ write, maxRecords = 5_000, maxPending = 5_000 }) {
  const written = new Map();
  const pending = new Map();
  const done = [];
  const seen = new Map();
  let count = 0;

  function remember(map, key, value) {
    map.set(key, value);
    if (map.size > maxPending) map.delete(map.keys().next().value);
  }

  return {
    transcriptLine(line) {
      let row;
      try {
        row = JSON.parse(line);
      } catch {
        return;
      }
      const at = Date.parse(row.timestamp);
      const content = row.message?.content;
      if (!Number.isFinite(at) || !Array.isArray(content)) return;
      for (const block of content) {
        if (block.type === "tool_use") remember(written, `${block.id}:call`, at);
        if (block.type === "tool_result") remember(written, `${block.tool_use_id}:result`, at);
      }
    },
    received(payload, receivedAt) {
      const item = payload.event?.item;
      if (payload.event?.type !== "timeline" || item?.type !== "tool_call") return;
      const phase = item.status === "running" ? "call" : "result";
      const key = `${item.callId}:${phase}`;
      // A long running call sends progress updates later: only the first event is a delivery sample.
      if (seen.has(key)) return;
      remember(seen, key, true);
      remember(pending, key, {
        agentId: payload.agentId,
        callId: item.callId,
        phase,
        seq: payload.seq ?? null,
        daemonAt: Date.parse(payload.timestamp),
        receivedAt,
        bytes: Buffer.byteLength(JSON.stringify(payload)),
      });
    },
    // Wait before pairing: the transcript line may be read after the event arrives.
    flush(now) {
      for (const [key, event] of pending) {
        if (now - event.receivedAt < SETTLE_MS) continue;
        pending.delete(key);
        if (count >= maxRecords) continue;
        count += 1;
        const writtenAt = written.get(key) ?? null;
        const record = { ...event, writtenAt };
        done.push(record);
        write(`${JSON.stringify(record)}\n`);
      }
    },
    summary() {
      const stats = (values) => {
        const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
        const at = (q) => sorted[Math.max(0, Math.ceil(sorted.length * q) - 1)] ?? null;
        return { n: sorted.length, p50: at(0.5), p95: at(0.95), max: at(1) };
      };
      const paired = done.filter((r) => r.writtenAt !== null);
      return {
        records: done.length,
        writeToDaemonMs: stats(paired.map((r) => r.daemonAt - r.writtenAt)),
        daemonToReceiveMs: stats(done.map((r) => r.receivedAt - r.daemonAt)),
        writeToReceiveMs: stats(paired.map((r) => r.receivedAt - r.writtenAt)),
        bytes: stats(done.map((r) => r.bytes)),
      };
    },
  };
}
