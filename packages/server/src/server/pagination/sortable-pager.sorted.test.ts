import { expect, test } from "vitest";

import { SortablePager } from "./sortable-pager.js";

interface Row {
  id: string;
  at: string;
  title: string;
}

function setup() {
  let reads = 0;
  const pager = new SortablePager<Row, "at" | "title">({
    validKeys: ["at", "title"],
    defaultSort: [{ key: "at", direction: "desc" }],
    label: "rows",
    getId: (row) => row.id,
    getSortValue: (row, key) => {
      reads += 1;
      return key === "at" ? Date.parse(row.at) : row.title;
    },
  });
  return { pager, reads: () => reads };
}

const rows = (): Row[] =>
  Array.from({ length: 200 }, (_, i) => ({
    id: `r${i}`,
    at: new Date((i * 37) % 11).toISOString(),
    title: `t${i % 3}`,
  }));

const sort = [
  { key: "title", direction: "asc" },
  { key: "at", direction: "desc" },
] as const;

test("sorted gives the same order as compare and reads each value once", () => {
  const { pager, reads } = setup();
  const input = rows();
  const result = pager.sorted(input, sort);
  expect(reads()).toBe(400);
  expect(result).toEqual([...input].sort((a, b) => pager.compare(a, b, sort)));
  expect(input[0].id).toBe("r0");
});

test("a record changed in place is ordered by its new value on the next call", () => {
  const { pager } = setup();
  const input = rows();
  pager.sorted(input, sort);
  input[5].title = "a";
  expect(pager.sorted(input, sort)[0].id).toBe("r5");
});
