import {
  parseAssistantImageOnlyBlock,
  type AssistantImageEntry,
} from "@/utils/assistant-image-metadata";

const PARTIAL_IMAGE_TAIL = /(?:!(?:\[[^\]]*)?(?:\]\([^)]*)?|<img(?:\s[^<>]*)?)$/i;

export type AssistantBlockItem =
  | { kind: "markdown"; key: string; start: number; block: string; isLast: boolean }
  | { kind: "images"; key: string; start: number; images: AssistantImageEntry[]; isLast: boolean };

const LABEL_MAX_LENGTH = 24;
const NOT_A_LABEL = /^(?:[#>|`]|[-+*]\s|\d+[.)]\s)|!\[|\]\(|[。.!?！？]$/;
// A label standing in its own block is absorbed only when it clearly names the next image.
const STANDALONE_LABEL = /(?:版|[:：])(?:\*\*)?$/;

function toCaption(line: string): string | null {
  const trimmed = line.trim();
  if (NOT_A_LABEL.test(trimmed)) return null;
  const text = trimmed
    .replace(/^\*\*(.*?)\*\*/, "$1")
    .replace(/[:：]$/, "")
    .trim();
  return text && text.length <= LABEL_MAX_LENGTH ? text : null;
}

/** Image-only blocks, plus blocks where short labels ("Mac版") each sit right above an image. */
function parseGalleryBlock(
  block: string,
): { entries: AssistantImageEntry[]; trailing: string | null } | null {
  const imageOnly = parseAssistantImageOnlyBlock(block);
  if (imageOnly) return { entries: imageOnly, trailing: null };
  const entries: AssistantImageEntry[] = [];
  let caption: string | null = null;
  let captionLine: string | null = null;
  for (const line of block.split("\n")) {
    if (!line.trim()) continue;
    const images = parseAssistantImageOnlyBlock(line);
    if (images) {
      const [first, ...rest] = images;
      entries.push(caption ? { ...first!, caption } : first!, ...rest);
      caption = null;
      continue;
    }
    if (caption) return null;
    caption = toCaption(line);
    if (!caption) return null;
    captionLine = line;
  }
  if (entries.length === 0) return null;
  // A label with no image yet (still streaming) stays as text under the gallery, so the
  // gallery above it is not torn down and rebuilt.
  return { entries, trailing: caption ? captionLine : null };
}

function standaloneCaption(item: AssistantBlockItem | undefined): string | null {
  if (item?.kind !== "markdown") return null;
  const block = item.block.trim();
  return !block.includes("\n") && STANDALONE_LABEL.test(block) ? toCaption(block) : null;
}

/**
 * Consecutive image-only blocks become one gallery so they share one swipeable slot.
 * Any other block (text, code, ...) stays a markdown block and ends the run.
 */
export function groupAssistantImageBlocks(blocks: string[]): AssistantBlockItem[] {
  const items: AssistantBlockItem[] = [];
  blocks.forEach((block, index) => {
    // While streaming, the last block may end in a half-written image token. Dropping it
    // keeps a gallery a gallery instead of flipping to markdown and back (a remount each time).
    const settled = index === blocks.length - 1 ? block.replace(PARTIAL_IMAGE_TAIL, "") : block;
    const parsed = parseGalleryBlock(settled);
    let entries = parsed?.entries;
    const caption = entries && !entries[0]!.caption ? standaloneCaption(items.at(-1)) : null;
    let start = index;
    if (entries && caption) {
      start = items.pop()!.start;
      entries = [{ ...entries[0]!, caption }, ...entries.slice(1)];
    }
    const previous = items[items.length - 1];
    if (entries && previous?.kind === "images") {
      previous.images.push(...entries);
    } else if (entries) {
      items.push({
        kind: "images",
        key: `images:${start}`,
        start,
        images: [...entries],
        isLast: false,
      });
    } else {
      items.push({ kind: "markdown", key: `block:${index}`, start: index, block, isLast: false });
    }
    if (parsed?.trailing) {
      const key = `tail:${index}`;
      items.push({ kind: "markdown", key, start: index, block: parsed.trailing, isLast: false });
    }
  });
  const last = items[items.length - 1];
  if (last) last.isLast = true;
  return items;
}

export interface GallerySlotLayout {
  /** The one slot every image of the gallery is shown in. */
  height: number;
  /** Each image fitted whole inside the slot. */
  sizes: { width: number; height: number }[];
}

export interface GallerySlotInput {
  aspectRatios: number[];
  availableWidth: number;
  /** Tallest an image may be, so one image never needs vertical scrolling to see whole. */
  maxHeight: number;
}

export function layoutAssistantImageSlot(input: GallerySlotInput): GallerySlotLayout {
  const { aspectRatios, availableWidth, maxHeight } = input;
  if (availableWidth <= 0) return { height: 0, sizes: [] };
  const sizes = aspectRatios.map((raw) => {
    const ratio = raw > 0 && Number.isFinite(raw) ? raw : 1;
    const height = Math.min(maxHeight, availableWidth / ratio);
    return { width: height * ratio, height };
  });
  return { height: Math.max(0, ...sizes.map((size) => size.height)), sizes };
}

/** Which image a horizontal scroll offset is showing. */
export function gallerySlideIndex(offset: number, slideWidth: number, count: number): number {
  if (slideWidth <= 0 || count <= 0) return 0;
  return Math.min(count - 1, Math.max(0, Math.round(offset / slideWidth)));
}
