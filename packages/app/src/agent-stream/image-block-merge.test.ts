import { describe, expect, it } from "vitest";
import type { StreamItem } from "@/types/stream";
import { mergeMessageImageBlocks } from "./image-gallery-merge";

const rows = (...texts: string[]): StreamItem[] =>
  texts.map((text, index) => ({
    kind: "assistant_message",
    id: `m:block:${index}`,
    blockGroupId: "m",
    blockIndex: index,
    text,
    timestamp: new Date(0),
  }));
const texts = (items: StreamItem[]) =>
  items.map((item) => (item.kind === "assistant_message" ? item.text : item.kind));

describe("mergeMessageImageBlocks", () => {
  it("joins labelled screenshot paragraphs into one row", () => {
    const input = rows("本文。", "Mac版\n![](/a.png)", "iPhone版\n![](/b.png)", "以上。");
    const output = mergeMessageImageBlocks(input);
    expect(texts(output)).toEqual([
      "本文。",
      "Mac版\n![](/a.png)\n\niPhone版\n![](/b.png)",
      "以上。",
    ]);
    expect(output[1]?.id).toBe("m:block:1");
    expect(mergeMessageImageBlocks(input)[1]).toBe(output[1]);
  });

  it("takes a standalone label with its images", () => {
    expect(texts(mergeMessageImageBlocks(rows("PC:", "![](/a.png)", "![](/b.png)")))).toEqual([
      "PC:\n\n![](/a.png)\n\n![](/b.png)",
    ]);
  });

  it("returns the same array when nothing joins", () => {
    const input = rows("一つ目。", "![](/a.png)", "二つ目。");
    expect(mergeMessageImageBlocks(input)).toBe(input);
  });
});
