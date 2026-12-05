import { createMarkdownParser } from "@/utils/markdown-parser";

/**
 * Chat markdown is parsed with `html: false`, so `<img src="…">` would show as raw text.
 * Rewrite it to `![alt](<src>)` so both ways of attaching an image render the same.
 * Width and height are dropped on purpose: every chat image uses the same frame.
 * Code (fences, indented blocks, backtick spans) is left as written.
 */

// Whitespace inside a tag may wrap a line but never crosses a blank one.
const SPACE = String.raw`(?:[ \t]+(?:\n[ \t]*)?|\n[ \t]*)`;
const ATTRIBUTE =
  SPACE + String.raw`[^\s"'=<>\x60/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|(?:(?!/>)[^\s"'=<>\x60])+))?`;
// Backtick spans (never across a blank line) and comments are matched first so a tag inside
// them is skipped. An escaped `\<img` stays text.
const CODE_SPAN_OR_IMG = new RegExp(
  String.raw`(?<!\x60)(\x60+)(?!\x60)(?:(?!\n[ \t]*\n)[\s\S])*?(?<!\x60)\1(?!\x60)` +
    String.raw`|<!--[\s\S]*?-->` +
    String.raw`|(?<!\\)<img((?:${ATTRIBUTE})+)\s*/?>`,
  "gi",
);
const NAMED_VALUE = /([^\s"'=<>`/]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
const HAS_IMG = /<img\s/i;
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" };

const blockParser = createMarkdownParser({ linkify: false });
blockParser.core.ruler.disable("inline");

function readAttributes(raw: string): Record<string, string> {
  const attributes: Record<string, string> = {};
  for (const match of raw.matchAll(NAMED_VALUE)) {
    const value = match[2] ?? match[3] ?? match[4] ?? "";
    attributes[match[1]!.toLowerCase()] = value.replace(
      /&(amp|lt|gt|quot|#39);/g,
      (_, name: string) => ENTITIES[name]!,
    );
  }
  return attributes;
}

function toMarkdownImage(tag: string, rawAttributes: string): string {
  const { src, alt } = readAttributes(rawAttributes);
  const source = src?.trim();
  if (!source || source.includes("\n")) return tag;
  const label = (alt ?? "").replace(/[[\]\n]/g, " ").trim();
  return `![${label}](<${source.replace(/</g, "%3C").replace(/>/g, "%3E")}>)`;
}

function rewriteText(text: string): string {
  return text.replace(CODE_SPAN_OR_IMG, (match, ticks, rawAttributes: string | undefined) =>
    rawAttributes === undefined ? match : toMarkdownImage(match, rawAttributes),
  );
}

// The same text is asked for by rendering, height estimates and gallery grouping.
const CACHE_LIMIT = 200;
const cache = new Map<string, string>();

export function htmlImagesToMarkdown(markdown: string): string {
  if (!HAS_IMG.test(markdown)) return markdown;
  const cached = cache.get(markdown);
  if (cached !== undefined) return cached;
  const result = rewriteOutsideCodeBlocks(markdown);
  cache.set(markdown, result);
  if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!);
  return result;
}

function rewriteOutsideCodeBlocks(markdown: string): string {
  const lines = markdown.split("\n");
  const codeRanges = blockParser
    .parse(markdown, {})
    .filter((token) => (token.type === "fence" || token.type === "code_block") && token.map)
    .map((token) => token.map!);
  const parts: string[] = [];
  let next = 0;
  for (const [start, end] of codeRanges) {
    if (start > next) parts.push(rewriteText(lines.slice(next, start).join("\n")));
    parts.push(lines.slice(start, end).join("\n"));
    next = end;
  }
  if (next < lines.length) parts.push(rewriteText(lines.slice(next).join("\n")));
  return parts.join("\n");
}
