import { describe, expect, it } from "vitest";
import {
  gallerySlideIndex,
  groupAssistantImageBlocks,
  layoutAssistantImageSlot,
} from "./assistant-image-gallery";

describe("groupAssistantImageBlocks", () => {
  it("merges consecutive image-only blocks and keeps text apart", () => {
    const items = groupAssistantImageBlocks([
      "hello",
      "![a](/a.png)",
      "![b](/b.png) ![c](/c.png)",
      "bye",
      "![d](/d.png)",
    ]);
    expect(items.map((item) => item.kind)).toEqual(["markdown", "images", "markdown", "images"]);
    const first = items[1];
    expect(first?.kind === "images" && first.images.map((image) => image.source)).toEqual([
      "/a.png",
      "/b.png",
      "/c.png",
    ]);
    expect(items.map((item) => item.isLast)).toEqual([false, false, false, true]);
  });

  it("does not treat an image with text as a gallery", () => {
    expect(groupAssistantImageBlocks(["see ![a](/a.png)"])[0]?.kind).toBe("markdown");
  });
});

describe("labelled screenshots", () => {
  const captions = (blocks: string[]) =>
    groupAssistantImageBlocks(blocks).map((item) =>
      item.kind === "images" ? item.images.map((image) => image.caption ?? "-") : item.block,
    );

  it("puts label+image paragraphs into one gallery", () => {
    expect(
      captions(["本文です。", "Mac版\n![](/a.png)", "iPhone版\n![](/b.png)", "答え方。"]),
    ).toEqual(["本文です。", ["Mac版", "iPhone版"], "答え方。"]);
  });

  it("absorbs a label standing in its own block", () => {
    expect(captions(["PC:", "![](/a.png)", "**iPhone版**", "![](/b.png)"])).toEqual([
      ["PC", "iPhone版"],
    ]);
  });

  it("leaves sentences, headings and lists alone", () => {
    for (const block of ["見てください。\n![](/a.png)", "## 画面\n![](/a.png)", "- ![](/a.png)"]) {
      expect(captions([block])).toEqual([block]);
    }
    expect(captions(["次の画像", "![](/a.png)"])).toEqual(["次の画像", ["-"]]);
  });
});

describe("layoutAssistantImageSlot", () => {
  it("shares one slot and fits a tall phone shot on one screen", () => {
    const slot = layoutAssistantImageSlot({
      aspectRatios: [1.6, 780 / 1688],
      availableWidth: 358,
      maxHeight: 506,
    });
    expect(slot.height).toBe(506);
    expect(slot.sizes[0]?.width).toBeCloseTo(358);
    expect(slot.sizes[1]?.height).toBe(506);
    expect(slot.sizes[1]!.width).toBeLessThan(358);
  });

  it("returns nothing before the width is measured", () => {
    expect(
      layoutAssistantImageSlot({ aspectRatios: [1], availableWidth: 0, maxHeight: 500 }).sizes,
    ).toEqual([]);
  });

  it("maps the scroll offset to an image index", () => {
    expect(gallerySlideIndex(0, 358, 2)).toBe(0);
    expect(gallerySlideIndex(200, 358, 2)).toBe(1);
    expect(gallerySlideIndex(900, 358, 2)).toBe(1);
  });
});

describe("review follow-ups", () => {
  it("keeps a gallery while the last image token is half written", () => {
    const items = groupAssistantImageBlocks(["![a](/a.png) ![b](/b"]);
    expect(items).toHaveLength(1);
    expect(items[0]?.kind).toBe("images");
    expect(groupAssistantImageBlocks(["![a](/a.png) ![b"])[0]?.kind).toBe("images");
  });
});

describe("a label still waiting for its image", () => {
  it("keeps the gallery and shows the trailing line under it", () => {
    const items = groupAssistantImageBlocks(["Mac版\n![](/a.png)\nWin"]);
    expect(items.map((item) => [item.kind, item.key, item.start])).toEqual([
      ["images", "images:0", 0],
      ["markdown", "tail:0", 0],
    ]);
    expect(items[1]?.kind === "markdown" && items[1].block).toBe("Win");
  });
});
