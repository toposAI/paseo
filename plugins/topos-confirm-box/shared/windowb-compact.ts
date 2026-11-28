/**
 * 指示の一覧の応答を小さくする。`jobs[].children[]` は `items[]` と同じ指示の写しなので、
 * 同じ鍵の item と同じ値の欄は送らず、欄の名前だけ(`same`)を送る。画面で元に戻す。
 */
import type { WindowBInstructionsOutput } from "./contract.js";

const SHARED = ["at", "atText", "text", "title", "kind", "stage", "detail", "alert"] as const;

type Child = NonNullable<WindowBInstructionsOutput["jobs"]>[number]["children"][number];
type Item = WindowBInstructionsOutput["items"][number];

function byKey(items: Item[]): Map<string, Record<string, unknown>> {
  return new Map(items.map((i) => [i.key, i as unknown as Record<string, unknown>]));
}

export function compactInstructionJobs(data: WindowBInstructionsOutput): WindowBInstructionsOutput {
  if (!data.jobs) return data;
  const items = byKey(data.items);
  return {
    ...data,
    jobs: data.jobs.map((job) => ({
      ...job,
      children: job.children.map((child) => {
        const item = items.get(child.key);
        if (!item) return child;
        const out: Record<string, unknown> = { ...child };
        const same: string[] = [];
        for (const f of SHARED) {
          if (out[f] === undefined || out[f] !== item[f]) continue;
          same.push(f);
          delete out[f];
        }
        if (same.length === 0) return child;
        // title は契約上必須なので空で置く
        if (same.includes("title")) out.title = "";
        return { ...out, same } as unknown as Child;
      }),
    })),
  };
}

export function expandInstructionJobs(data: WindowBInstructionsOutput): WindowBInstructionsOutput {
  if (!data.jobs) return data;
  const items = byKey(data.items);
  return {
    ...data,
    jobs: data.jobs.map((job) => ({
      ...job,
      children: job.children.map((child) => {
        const { same, ...rest } = child;
        const item = items.get(child.key);
        if (!same || !item) return child;
        const out: Record<string, unknown> = { ...rest };
        for (const f of same) out[f] = item[f];
        return out as unknown as Child;
      }),
    })),
  };
}
