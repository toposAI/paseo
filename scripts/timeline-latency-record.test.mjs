import assert from "node:assert/strict";
import { test } from "node:test";
import { createProbeRecorder } from "./timeline-latency-record.mjs";

test("records only times, ids and sizes, up to the cap", () => {
  const lines = [];
  const recorder = createProbeRecorder({ write: (line) => lines.push(line), maxRecords: 2 });
  for (const id of ["a", "b", "c"]) {
    recorder.transcriptLine(
      JSON.stringify({
        timestamp: new Date(1000).toISOString(),
        message: { content: [{ type: "tool_use", id, input: { key: "secret" } }] },
      }),
    );
    recorder.received(
      {
        agentId: "agent",
        timestamp: new Date(1100).toISOString(),
        event: {
          type: "timeline",
          item: { type: "tool_call", callId: id, status: "running", detail: "secret" },
        },
      },
      1200,
    );
  }
  recorder.flush(10_000);
  assert.equal(lines.length, 2);
  assert.ok(!lines.join("").includes("secret"));
  assert.equal(recorder.summary().writeToReceiveMs.max, 200);
});
