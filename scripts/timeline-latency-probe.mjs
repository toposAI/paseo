#!/usr/bin/env node
// Measures transcript write -> daemon ingest -> probe receive for live agent timelines.
// Read only (sends no prompt). Records times, ids and sizes, never message bodies.
// usage: node timeline-latency-probe.mjs <cli-dist-dir> <out.jsonl> [minutes]
import { appendFileSync, closeSync, openSync, readSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createProbeRecorder } from "./timeline-latency-record.mjs";

const [cliDist, out, minutes = "5"] = process.argv.slice(2);
if (!cliDist || !out) {
  console.error("usage: timeline-latency-probe.mjs <cli-dist-dir> <out.jsonl> [minutes]");
  process.exit(2);
}
const { connectToDaemon, fetchAllAgents } = await import(
  pathToFileURL(path.resolve(cliDist, "utils/client.js")).href
);
const { selectDaemonTarget } = await import(
  pathToFileURL(path.resolve(cliDist, "utils/daemon-target.js")).href
);
const client = await connectToDaemon({ target: selectDaemonTarget({}) });
const agents = (await fetchAllAgents(client))
  .map((entry) => entry.agent ?? entry)
  .filter((agent) => agent.status === "running")
  .slice(0, 20);
const recorder = createProbeRecorder({ write: (line) => appendFileSync(out, line) });

const projects = path.join(homedir(), ".claude", "projects");
const tails = new Map();
function findTranscript(sessionId) {
  for (const dir of readdirSync(projects)) {
    const file = path.join(projects, dir, `${sessionId}.jsonl`);
    try {
      return { file, offset: statSync(file).size, rest: "" };
    } catch {
      // not in this project directory
    }
  }
  return null;
}
function readTranscripts() {
  for (const tail of tails.values()) {
    const size = statSync(tail.file).size;
    if (size <= tail.offset) continue;
    const buffer = Buffer.alloc(Math.min(size - tail.offset, 8 * 1024 * 1024));
    const fd = openSync(tail.file, "r");
    const read = readSync(fd, buffer, 0, buffer.length, tail.offset);
    closeSync(fd);
    tail.offset += read;
    const lines = (tail.rest + buffer.toString("utf8", 0, read)).split("\n");
    tail.rest = lines.pop();
    for (const line of lines) recorder.transcriptLine(line);
  }
}
for (const agent of agents) {
  const sessionId = agent.persistence?.sessionId ?? agent.runtimeInfo?.sessionId;
  const tail = sessionId && findTranscript(sessionId);
  if (tail) tails.set(agent.id, tail);
}

client.on("agent_stream", (message) => recorder.received(message.payload, Date.now()));
const observation = client.observeTimeline(agents.map((agent) => agent.id));
observation.subscribe({ snapshot: () => {}, update: () => {} });
await observation.ready;
console.log(`watching agents=${agents.length} transcripts=${tails.size}`);

const timer = setInterval(() => {
  readTranscripts();
  recorder.flush(Date.now());
}, 500);
setTimeout(async () => {
  clearInterval(timer);
  readTranscripts();
  recorder.flush(Number.POSITIVE_INFINITY);
  console.log(JSON.stringify(recorder.summary()));
  await client.close();
  process.exit(0);
}, Number(minutes) * 60_000);
